import { Model, Plugin } from '@opencode/plugin';
import { Admission, abortable, denyAll, parseOptions, parseRequest, profiles, prompt, projectPermissions, status, type Profile } from '../core';

const worker = 'aorchestra-minimal-worker';
const toolName = 'delegate';
const policy = 'Direct execution is the default. Delegate only for independent context, specialization or verification. Choose a configured model and the least powerful profile. Supply a concrete objective, constraints and relevant context. Verify the result yourself. You own the full task.';
const schema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    instructions: { type: 'string', minLength: 1, maxLength: 8000 },
    context: { type: 'string', maxLength: 24000 },
    tools: { enum: ['readonly', 'workspace'] },
    model: { type: 'string' },
  },
  required: ['instructions', 'tools', 'model'],
} as const;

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
      if (parent.parentID || closing) {
        delete event.tools[toolName];
        return;
      }
      if (event.tools[toolName]) event.system.push({
        type: 'text',
        text: policy + '\nConfigured model pool: ' + config.models.join(', '),
      });
    });

    await ctx.tool.hook('execute.before', async (event) => {
      if (event.agent === worker || active.has(event.sessionID)) {
        const run = active.get(event.sessionID);
        if (!run || run.signal.aborted || event.codemode ||
            !new Set<string>(profiles[run.profile]).has(event.tool))
          throw new Error('WORKER_TOOL_DENIED: ' + event.tool);
        return;
      }
      // Prevent new local parent mutation calls during admitted delegations.
      // This is not a filesystem sandbox or a cross-process lock.
      if (!['read', 'grep', 'glob', toolName].includes(event.tool)) {
        if (admission.active) throw new Error('DELEGATION_ACTIVE: wait for delegated work');
        externalCalls.add(event.sessionID + ':' + event.id);
      }
    });

    await ctx.tool.hook('execute.after', (event) => {
      externalCalls.delete(event.sessionID + ':' + event.id);
    });

    await ctx.permission.hook('evaluate', (event) => {
      if (event.agent !== worker && !active.has(event.sessionID)) return;
      const run = active.get(event.sessionID);
      const allowed = run?.profile === 'workspace' ? ['read', 'edit'] : ['read'];
      if (!run || run.signal.aborted || !allowed.includes(event.action))
        event.effect = 'deny';
      // Never promote ask or deny.
    });

    await ctx.tool.transform((editor) => {
      editor.add({
        name: toolName,
        options: { codemode: false, permission: toolName },
        description: 'Delegate one task to a fresh native child session. Optional; direct execution is preferred. readonly allows read only; workspace also allows native edit/write, but no shell. Returns runtime outcome, not proof of correctness.',
        input: schema,
        execute: async (raw, execution) => {
          const request = parseRequest(raw);
          if (closing || execution.agent === worker) throw new Error('DELEGATION_DISABLED');
          execution.signal.throwIfAborted();
          const parent = await ctx.session.get({ sessionID: execution.sessionID });
          if (parent.parentID || parent.agent !== execution.agent)
            throw new Error('PRIMARY_ONLY');
          if (!config.models.includes(request.model)) throw new Error('MODEL_OUTSIDE_POOL');
          const model = Model.Ref.parse(request.model);
          const catalog = (await ctx.model.list()).data;
          if (!catalog.some((item) => item.providerID === model.providerID && item.id === model.id && item.capabilities.tools))
            throw new Error('MODEL_UNAVAILABLE');
          const agent = (await ctx.agent.get({ agentID: execution.agent })).data;
          const permissions = projectPermissions(request.tools, [...agent.permissions, ...(parent.permissions ?? [])]);
          if (closing || externalCalls.size) throw new Error('DELEGATION_BUSY_OR_UNSAFE');
          execution.signal.throwIfAborted();
          const release = admission.acquire(request.tools);
          const controller = new AbortController();
          controllers.add(controller);
          const deadline = AbortSignal.timeout(config.timeoutMs);
          const signal = AbortSignal.any([execution.signal, controller.signal, deadline]);

          const run = async () => {
            let child: Awaited<ReturnType<typeof ctx.session.create>> | undefined;
            let safe = false;
            let output = '';
            let outcome: unknown;
            let error: string | undefined;
            let terminal: ReturnType<typeof status> = 'failed';
            let usage: { tokens: unknown; cost: unknown } | undefined;
            try {
              signal.throwIfAborted();
              // Do not race creation or prompt admission: retain the ID before cleanup.
              child = await ctx.session.create({
                parentID: parent.id,
                agent: worker,
                model,
                permissions,
                title: 'AOrchestra delegation',
              });
              active.set(child.id, { profile: request.tools, signal });
              signal.throwIfAborted();
              await execution.progress({ title: 'AOrchestra delegation', childSessionID: child.id });
              await ctx.session.prompt({ sessionID: child.id, text: prompt(request), delivery: 'steer' });
              signal.throwIfAborted();
              await abortable(ctx.session.wait({ sessionID: child.id }, { signal }), signal);
              signal.throwIfAborted();
              const completed = await ctx.session.get({ sessionID: child.id }, { signal });
              outcome = completed.outcome;
              usage = { tokens: completed.tokens, cost: completed.cost };
              const messages = await ctx.session.context({ sessionID: child.id }, { signal });
              const last = messages.filter((message) => message.type === 'assistant').at(-1);
              output = last?.type === 'assistant'
                ? last.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')
                : '';
              if (outcome !== 'succeeded') error = 'NATIVE_OUTCOME: ' + String(outcome);
              else if (!output.trim()) { outcome = undefined; error = 'NO_ASSISTANT_OUTPUT'; }
              terminal = status(outcome, execution.signal.aborted || controller.signal.aborted, deadline.aborted);
            } catch (cause) {
              error = cause instanceof Error ? cause.message : String(cause);
              terminal = status(undefined, execution.signal.aborted || controller.signal.aborted, deadline.aborted);
            } finally {
              controller.abort();
              if (child) {
                try {
                  // Revoke native permissions before interrupting. Retain the transcript.
                  const cleanup = AbortSignal.timeout(10000);
                  const childId = child.id;
                  const errors: string[] = [];
                  try {
                    await abortable(ctx.session.update({ sessionID: childId, permissions: [{ ...denyAll }] }, { signal: cleanup }), cleanup);
                  } catch (cause) { errors.push('REVOKE: ' + String(cause)); }
                  try {
                    const interrupt = AbortSignal.timeout(10000);
                    await abortable(ctx.session.interrupt({ sessionID: childId, resume: false }, { signal: interrupt }), interrupt);
                    await abortable(ctx.session.wait({ sessionID: childId }, { signal: interrupt }), interrupt);
                  } catch (cause) { errors.push('INTERRUPT: ' + String(cause)); }
                  if (errors.length) throw new Error(errors.join('; '));
                  safe = true;
                } catch (cause) {
                  error = [error, 'CLEANUP_UNCONFIRMED: ' + String(cause)].filter(Boolean).join('\n');
                } finally {
                  active.delete(child.id);
                }
              }
              // Creation failure may mean an unknown server-side session; quarantine.
              controllers.delete(controller);
              release(safe);
            }
            const result = {
              sessionId: child?.id ?? null,
              status: safe ? terminal : 'failed',
              output: output.length > 12000 ? output.slice(0, 12000) + '\n[Truncated; inspect native transcript.]' : output,
              error,
              usage,
              verified: false,
            };
            return { content: JSON.stringify(result), metadata: child ? { childSessionID: child.id } : {} };
          };
          const job = run();
          pending.add(job);
          try { return await job; }
          finally { pending.delete(job); }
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
