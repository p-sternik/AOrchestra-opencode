import { Model, Plugin } from '@opencode/plugin';
import {
  Admission,
  abortable,
  denyAll,
  mutationTools,
  parseOptions,
  parseRequest,
  selectTools,
  prompt,
  projectPermissions,
  status,
  type Selection,
} from '../core';

const worker = 'aorchestra-minimal-worker';
const toolName = 'delegate';
type Run = {
  selection: Selection;
  remoteStarted: boolean;
  signal: AbortSignal;
  controller: AbortController;
  owned: boolean;
  done: Promise<unknown>;
};

export default Plugin.define({
  id: 'aorchestra-minimal-experiment',
  async setup(ctx) {
    if (ctx.app.version !== '2.4.4' && ctx.app.version !== 'v2.4.4')
      throw new Error('UNVALIDATED_OPENCODE_VERSION');
    const config = parseOptions(ctx.options);
    const admission = new Admission();
    const active = new Map<string, Run>();
    const externalCalls = new Set<string>();
    let closing = false;
    let modelHints = '';

    // Observe the native catalog's rebuild; do not make a new model or routing call.
    if (config.models.length > 1) {
      await ctx.model.transform((editor) => {
        modelHints = config.models
          .flatMap((id) => {
            const ref = Model.Ref.parse(id);
            const model = editor.get(ref.providerID, ref.id);
            if (!model) return [];
            return [
              id +
                ': context ' +
                model.limit.context +
                ', output ' +
                model.limit.output +
                ', tools ' +
                (model.capabilities.tools ? mutationTools(model).join('/') + '/read/MCP' : 'none'),
            ];
          })
          .join('; ');
      });
    }

    // V2 AgentEditor.update is an upsert (core/src/agent.ts).
    await ctx.agent.transform((editor) => {
      editor.update(worker, (agent) => {
        agent.mode = 'subagent';
        agent.hidden = true;
        agent.description = 'Ephemeral task-specific worker';
        agent.steps = 12;
        agent.permissions = [{ ...denyAll }];
      });
    });

    await ctx.session.hook('context', async (event) => {
      if (event.agent === worker || active.has(event.sessionID)) {
        const run = active.get(event.sessionID);
        if (event.agent !== worker || !run?.owned || run.signal.aborted)
          throw new Error('WORKER_INACTIVE');
        for (const name of Object.keys(event.tools))
          if (!run.selection.ids.has(name)) delete event.tools[name];
        return;
      }
      if (!event.tools[toolName]) return;
      const parent = await ctx.session.get({ sessionID: event.sessionID });
      if (parent.parentID || closing) delete event.tools[toolName];
      else if (modelHints)
        event.tools[toolName].description +=
          '\nModel catalog hints (availability checked at execution): ' + modelHints;
    });

    await ctx.tool.hook('execute.before', async (event) => {
      if (event.agent === worker || active.has(event.sessionID)) {
        const run = active.get(event.sessionID);
        if (
          event.agent !== worker ||
          !run?.owned ||
          run.signal.aborted ||
          event.codemode ||
          !run.selection.ids.has(event.tool)
        )
          throw new Error('WORKER_TOOL_DENIED: ' + event.tool);
        if (run.selection.remote && !['read', 'edit', 'write', 'patch'].includes(event.tool))
          run.remoteStarted = true;
        return;
      }
      // A missing tool can fail before execute.after; do not retain its call ID.
      // Other installed plugins are trusted; this is not a cross-process lock.
      if (!['read', 'grep', 'glob', toolName].includes(event.tool)) {
        if (admission.active) throw new Error('DELEGATION_ACTIVE: wait for delegated work');
        if (event.info) externalCalls.add(event.sessionID + ':' + event.id);
      }
    });

    await ctx.tool.hook('execute.after', (event) => {
      externalCalls.delete(event.sessionID + ':' + event.id);
    });

    await ctx.permission.hook('evaluate', (event) => {
      if (event.agent !== worker && !active.has(event.sessionID)) return;
      const run = active.get(event.sessionID);
      if (
        event.agent !== worker ||
        !run?.owned ||
        run.signal.aborted ||
        !run.selection.actions.has(event.action)
      )
        event.effect = 'deny';
      // Never promote ask or deny.
    });

    await ctx.tool.transform((editor) => {
      editor.add({
        name: toolName,
        options: { codemode: false, permission: toolName },
        description:
          'Direct execution is the default. Batch independent native operations in the primary when available. Delegate only when context isolation, specialization or verification outweighs the handoff. Never delegate to bypass permissions. Select exact native tool IDs or MCP catalog server.tool names; [] means no tools. Supported: read, edit, write, patch, connected MCP tools. Shell, search and execute stay with the primary. MCP tools may mutate remote systems. Supply a concrete objective and relevant context; verify the result yourself.',
        input: {
          type: 'object',
          additionalProperties: false,
          properties: {
            instructions: { type: 'string', minLength: 1, maxLength: 8000 },
            context: { type: 'string', maxLength: 24000 },
            tools: { type: 'array', items: { type: 'string' }, uniqueItems: true, maxItems: 32 },
            model: { enum: config.models },
          },
          required: ['instructions', 'tools', 'model'],
        },
        execute: async (raw, execution) => {
          const request = parseRequest(raw);
          if (closing || execution.agent === worker) throw new Error('DELEGATION_DISABLED');
          if (!config.models.includes(request.model)) throw new Error('MODEL_OUTSIDE_POOL');
          const controller = new AbortController();
          const deadline = AbortSignal.timeout(config.timeoutMs);
          const signal = AbortSignal.any([execution.signal, controller.signal, deadline]);
          const call = <T>(operation: () => Promise<T>) => abortable(operation, signal);
          const parent = await call(() =>
            ctx.session.get({ sessionID: execution.sessionID }, { signal }),
          );
          if (parent.parentID || (parent.agent !== undefined && parent.agent !== execution.agent))
            throw new Error('PRIMARY_ONLY');
          const model = Model.Ref.parse(request.model);
          // Parent identity is checked before starting independent read-only preflight calls.
          const [catalogResult, agentResult] = await Promise.all([
            call(() => ctx.model.list({}, { signal })),
            call(() => ctx.agent.get({ agentID: execution.agent }, { signal })),
          ]).catch((cause) => {
            controller.abort(cause);
            throw cause;
          });
          const catalog = catalogResult.data;
          const selectedModel = catalog.find(
            (item) =>
              item.providerID === model.providerID &&
              item.id === model.id &&
              (item.type === undefined || item.type === 'chat') &&
              (request.tools.length === 0 || item.capabilities.tools) &&
              (model.variant === undefined ||
                item.variants.some((variant) => variant.id === model.variant)),
          );
          if (!selectedModel) throw new Error('MODEL_UNAVAILABLE');
          if (
            request.tools.some(
              (name) =>
                ['edit', 'write', 'patch'].includes(name) &&
                !mutationTools(selectedModel).includes(name),
            )
          )
            throw new Error('MODEL_TOOL_INCOMPATIBLE: ' + mutationTools(selectedModel).join(', '));
          const agent = agentResult.data;
          if (agent.mode === 'subagent' || agent.hidden) throw new Error('PRIMARY_ONLY');
          const registry = request.tools.length ? await call(() => ctx.tool.list()) : [];
          const servers = registry.some(
            (tool) =>
              tool.options?.namespace &&
              request.tools.some(
                (name) => name === tool.id || name.startsWith(tool.options!.namespace + '.'),
              ),
          )
            ? (await call(() => ctx.mcp.list({}, { signal }))).data
                .filter((server) => server.status.status === 'connected')
                .map((server) => server.name)
            : [];
          const selection = selectTools(request.tools, registry, servers);
          const permissions = projectPermissions(selection.actions, [
            ...agent.permissions,
            ...(parent.permissions ?? []),
          ]);
          if (closing || externalCalls.size) throw new Error('DELEGATION_BUSY_OR_UNSAFE');
          signal.throwIfAborted();
          const release = admission.acquire(selection.mode);
          const childId = 'ses_' + crypto.randomUUID();
          // One registry owns the entire admitted lifetime, including creation and shutdown.
          const entry: Run = {
            selection,
            remoteStarted: false,
            signal,
            controller,
            owned: false,
            done: Promise.resolve(),
          };
          active.set(childId, entry);

          const run = async () => {
            let dispatched = false;
            let idle = false;
            let output = '';
            let error: string | undefined;
            let terminal: ReturnType<typeof status> = 'failed';
            let usage: { tokens: unknown; cost: unknown } | undefined;
            const owns = (child: Awaited<ReturnType<typeof ctx.session.get>>) =>
              child.id === childId && child.parentID === parent.id && child.agent === worker;
            try {
              const child = await call(() => {
                dispatched = true;
                return ctx.session.create(
                  {
                    id: childId,
                    parentID: parent.id,
                    agent: worker,
                    model,
                    permissions,
                    title: 'AOrchestra delegation',
                  },
                  { signal },
                );
              });
              if (!owns(child)) throw new Error('SESSION_OWNERSHIP_MISMATCH');
              entry.owned = true;
              if (
                child.model?.id !== model.id ||
                child.model.providerID !== model.providerID ||
                (model.variant !== undefined && child.model.variant !== model.variant)
              )
                throw new Error('SESSION_MODEL_MISMATCH');
              await call(() =>
                execution.progress({ title: 'AOrchestra delegation', childSessionID: childId }),
              );
              await call(() =>
                ctx.session.prompt(
                  { sessionID: childId, text: prompt(request), delivery: 'steer' },
                  { signal },
                ),
              );
              await call(() => ctx.session.wait({ sessionID: childId }, { signal }));
              const completed = await call(() =>
                ctx.session.get({ sessionID: childId }, { signal }),
              );
              if (!owns(completed)) throw new Error('SESSION_OWNERSHIP_MISMATCH');
              const outcome = completed.outcome;
              idle = outcome === 'succeeded' || outcome === 'failed' || outcome === 'interrupted';
              usage = { tokens: completed.tokens, cost: completed.cost };
              const messages = await call(() =>
                ctx.session.context({ sessionID: childId }, { signal }),
              );
              signal.throwIfAborted();
              const last = messages.filter((message) => message.type === 'assistant').at(-1);
              output =
                last?.type === 'assistant'
                  ? last.content
                      .flatMap((part) => (part.type === 'text' ? [part.text] : []))
                      .join('\n')
                  : '';
              terminal = status(outcome, false, false);
              if (outcome !== 'succeeded') error = 'NATIVE_OUTCOME: ' + String(outcome);
              else if (!output.trim()) {
                terminal = 'failed';
                error = 'NO_ASSISTANT_OUTPUT';
              }
            } catch (cause) {
              error = cause instanceof Error ? cause.message : String(cause);
              terminal = status(
                undefined,
                signal.aborted,
                deadline.aborted && signal.reason === deadline.reason,
              );
            } finally {
              controller.abort();
              const errors: string[] = [];
              const cleanup = <T>(operation: (signal: AbortSignal) => Promise<T>) => {
                const signal = AbortSignal.timeout(10000);
                return abortable(() => operation(signal), signal);
              };
              if (dispatched && !entry.owned) {
                try {
                  entry.owned = owns(
                    await cleanup((signal) => ctx.session.get({ sessionID: childId }, { signal })),
                  );
                } catch {
                  // The create may have reached the server. Never assume the ID is ours.
                }
                if (!entry.owned) errors.push('CREATE_OR_OWNERSHIP_UNCONFIRMED');
              }
              if (entry.owned) {
                try {
                  await cleanup((signal) =>
                    ctx.session.update(
                      { sessionID: childId, permissions: [{ ...denyAll }] },
                      { signal },
                    ),
                  );
                } catch (cause) {
                  errors.push('REVOKE: ' + String(cause));
                }
                if (!idle) {
                  try {
                    await cleanup((signal) =>
                      ctx.session.interrupt({ sessionID: childId, resume: false }, { signal }),
                    );
                    await cleanup((signal) => ctx.session.wait({ sessionID: childId }, { signal }));
                  } catch (cause) {
                    errors.push('INTERRUPT: ' + String(cause));
                  }
                }
              }
              // A remote tool may continue after transport cancellation. Do not claim a rollback.
              if (entry.remoteStarted && terminal !== 'completed')
                errors.push('REMOTE_OUTCOME_UNCONFIRMED');
              if (errors.length)
                error = [error, 'CLEANUP_UNCONFIRMED: ' + errors.join('; ')]
                  .filter(Boolean)
                  .join('\n');
              active.delete(childId);
              release(errors.length === 0);
              if (errors.length) terminal = 'failed';
            }
            const result = {
              sessionId: childId,
              status: terminal,
              output:
                output.length > 12000
                  ? output.slice(0, 12000) + '\n[Truncated; inspect native transcript.]'
                  : output,
              error,
              usage,
              verified: false,
            };
            return { content: JSON.stringify(result), metadata: { childSessionID: childId } };
          };
          const job = run();
          entry.done = job;
          return job;
        },
      });
    });

    return async () => {
      closing = true;
      const runs = [...active.values()];
      for (const run of runs) run.controller.abort();
      await Promise.allSettled(runs.map((run) => run.done));
    };
  },
});
