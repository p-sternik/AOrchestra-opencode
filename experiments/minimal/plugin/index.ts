import { Model, Plugin } from '@opencode/plugin';
import {
  Admission,
  abortable,
  denyAll,
  parseOptions,
  parseRequest,
  profiles,
  prompt,
  projectPermissions,
  status,
  type Profile,
} from '../core';

const worker = 'aorchestra-minimal-worker';
const toolName = 'delegate';

export default Plugin.define({
  id: 'aorchestra-minimal-experiment',
  async setup(ctx) {
    if (ctx.app.version !== '2.4.4' && ctx.app.version !== 'v2.4.4')
      throw new Error('UNVALIDATED_OPENCODE_VERSION');
    const config = parseOptions(ctx.options);
    const admission = new Admission();
    const active = new Map<string, { profile: Profile; signal: AbortSignal }>();
    const controllers = new Set<AbortController>();
    const externalCalls = new Set<string>();
    const pending = new Set<Promise<unknown>>();
    let closing = false;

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
      if (event.agent === worker) {
        const run = active.get(event.sessionID);
        if (!run || run.signal.aborted) throw new Error('WORKER_INACTIVE');
        const allowed = new Set<string>(profiles[run.profile]);
        for (const name of Object.keys(event.tools))
          if (!allowed.has(name)) delete event.tools[name];
        return;
      }
      if (!event.tools[toolName]) return;
      const parent = await ctx.session.get({ sessionID: event.sessionID });
      if (parent.parentID || closing) delete event.tools[toolName];
    });

    await ctx.tool.hook('execute.before', async (event) => {
      if (event.agent === worker || active.has(event.sessionID)) {
        const run = active.get(event.sessionID);
        if (
          !run ||
          run.signal.aborted ||
          event.codemode ||
          !new Set<string>(profiles[run.profile]).has(event.tool)
        )
          throw new Error('WORKER_TOOL_DENIED: ' + event.tool);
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
      const allowed = run?.profile === 'workspace' ? ['read', 'edit'] : ['read'];
      if (!run || run.signal.aborted || !allowed.includes(event.action)) event.effect = 'deny';
      // Never promote ask or deny.
    });

    await ctx.tool.transform((editor) => {
      editor.add({
        name: toolName,
        options: { codemode: false, permission: toolName },
        description:
          'Direct execution is the default. Delegate only for independent context, specialization or verification. Choose the least powerful profile: readonly permits read; workspace adds edit/write, not shell. Provide a concrete objective and relevant context. Verify the returned result yourself; you own the complete task.',
        input: {
          type: 'object',
          additionalProperties: false,
          properties: {
            instructions: { type: 'string', minLength: 1, maxLength: 8000 },
            context: { type: 'string', maxLength: 24000 },
            tools: { enum: ['readonly', 'workspace'] },
            model: { enum: config.models },
          },
          required: ['instructions', 'tools', 'model'],
        },
        execute: async (raw, execution) => {
          const request = parseRequest(raw);
          if (closing || execution.agent === worker) throw new Error('DELEGATION_DISABLED');
          execution.signal.throwIfAborted();
          const parent = await ctx.session.get({ sessionID: execution.sessionID });
          if (parent.parentID || (parent.agent !== undefined && parent.agent !== execution.agent))
            throw new Error('PRIMARY_ONLY');
          if (!config.models.includes(request.model)) throw new Error('MODEL_OUTSIDE_POOL');
          const model = Model.Ref.parse(request.model);
          const catalog = (await ctx.model.list()).data;
          if (
            !catalog.some(
              (item) =>
                item.providerID === model.providerID &&
                item.id === model.id &&
                item.capabilities.tools,
            )
          )
            throw new Error('MODEL_UNAVAILABLE');
          const agent = (await ctx.agent.get({ agentID: execution.agent })).data;
          if (agent.mode === 'subagent' || agent.hidden) throw new Error('PRIMARY_ONLY');
          const permissions = projectPermissions(request.tools, [
            ...agent.permissions,
            ...(parent.permissions ?? []),
          ]);
          if (closing || externalCalls.size) throw new Error('DELEGATION_BUSY_OR_UNSAFE');
          execution.signal.throwIfAborted();
          const release = admission.acquire(request.tools);
          const controller = new AbortController();
          controllers.add(controller);
          const deadline = AbortSignal.timeout(config.timeoutMs);
          const signal = AbortSignal.any([execution.signal, controller.signal, deadline]);

          const run = async () => {
            // The public create API accepts an explicit session ID. Keep it even
            // if the transport fails before returning the created session.
            const childId = 'ses_' + crypto.randomUUID();
            let dispatched = false;
            let created = false;
            let idle = false;
            let safe = false;
            let output = '';
            let error: string | undefined;
            let terminal: ReturnType<typeof status> = 'failed';
            let usage: { tokens: unknown; cost: unknown } | undefined;
            try {
              const child = await abortable(
                () => {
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
                },
                signal,
              );
              if (child.id !== childId || child.parentID !== parent.id)
                throw new Error('SESSION_OWNERSHIP_MISMATCH');
              created = true;
              active.set(childId, { profile: request.tools, signal });
              await abortable(
                () =>
                  execution.progress({
                    title: 'AOrchestra delegation',
                    childSessionID: childId,
                  }),
                signal,
              );
              await abortable(
                () =>
                  ctx.session.prompt(
                    { sessionID: childId, text: prompt(request), delivery: 'steer' },
                    { signal },
                  ),
                signal,
              );
              await abortable(() => ctx.session.wait({ sessionID: childId }, { signal }), signal);
              idle = true;
              const completed = await abortable(
                () => ctx.session.get({ sessionID: childId }, { signal }),
                signal,
              );
              const outcome = completed.outcome;
              usage = { tokens: completed.tokens, cost: completed.cost };
              const messages = await abortable(
                () => ctx.session.context({ sessionID: childId }, { signal }),
                signal,
              );
              signal.throwIfAborted();
              const last = messages.filter((message) => message.type === 'assistant').at(-1);
              output =
                last?.type === 'assistant'
                  ? last.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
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
                execution.signal.aborted || controller.signal.aborted,
                deadline.aborted,
              );
            } finally {
              controller.abort();
              // Revoke first. Even late prompt admission cannot use worker tools.
              // A create without acknowledgement is never declared safe.
              const errors: string[] = [];
              if (dispatched) {
                  try {
                  const cleanup = AbortSignal.timeout(10000);
                  await abortable(
                  () =>
                    ctx.session.update(
                      { sessionID: childId, permissions: [{ ...denyAll }] },
                      { signal: cleanup },
                    ),
                  cleanup,
                );
                  } catch (cause) {
                  errors.push('REVOKE: ' + String(cause));
                }
                if (!idle) {
                  try {
                  const cleanup = AbortSignal.timeout(10000);
                  await abortable(
                    () =>
                      ctx.session.interrupt(
                        { sessionID: childId, resume: false },
                        { signal: cleanup },
                      ),
                    cleanup,
                  );
                  await abortable(
                    () => ctx.session.wait({ sessionID: childId }, { signal: cleanup }),
                    cleanup,
                  );
                  } catch (cause) {
                  errors.push('INTERRUPT: ' + String(cause));
                }
                }
                if (!created) errors.push('CREATE_UNCONFIRMED');
              }
              safe = errors.length === 0;
              if (!safe)
                error = [error, 'CLEANUP_UNCONFIRMED: ' + errors.join('; ')]
                  .filter(Boolean)
                  .join('\n');
              active.delete(childId);
              controllers.delete(controller);
              release(safe);
            }
            const result = {
              sessionId: childId,
              status: safe ? terminal : 'failed',
              output:
                output.length > 12000
                  ? output.slice(0, 12000) + '\n[Truncated; inspect native transcript.]'
                  : output,
              error,
              usage,
              verified: false,
            };
            return {
              content: JSON.stringify(result),
              metadata: { childSessionID: childId },
            };
          };
          const job = run();
          pending.add(job);
          try {
            return await job;
          } finally {
            pending.delete(job);
          }
        },
      });
    });

    return async () => {
      closing = true;
      for (const controller of controllers) controller.abort();
      await Promise.allSettled(pending);
    };
  },
});
