export type Profile = 'readonly' | 'workspace';
export type Rule = { action: string; resource: string; effect: 'allow' | 'ask' | 'deny' };
export type Request = { instructions: string; context?: string; tools: Profile; model: string };
export const profiles = {
  readonly: ['read'],
  workspace: ['read', 'edit', 'write'],
} as const;
export const denyAll: Rule = { action: '*', resource: '*', effect: 'deny' };

export function parseRequest(value: unknown): Request {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('INVALID_REQUEST');
  const input = Object.fromEntries(Object.entries(value));
  if (
    Object.keys(input).some((key) => !['instructions', 'context', 'tools', 'model'].includes(key))
  )
    throw new Error('UNKNOWN_REQUEST_FIELD');
  const { instructions, context, tools, model } = input;
  if (typeof instructions !== 'string' || !instructions.trim() || instructions.length > 8000)
    throw new Error('INVALID_INSTRUCTIONS');
  if (context !== undefined && (typeof context !== 'string' || context.length > 24000))
    throw new Error('INVALID_CONTEXT');
  if (tools !== 'readonly' && tools !== 'workspace') throw new Error('INVALID_PROFILE');
  if (typeof model !== 'string' || !/^[^\s/#]+\/[^\s#]+$/.test(model))
    throw new Error('INVALID_MODEL');
  return { instructions, context, tools, model };
}

export function parseOptions(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('INVALID_OPTIONS');
  const options = Object.fromEntries(Object.entries(value));
  if (Object.keys(options).some((key) => !['experimental', 'models', 'timeoutMs'].includes(key)))
    throw new Error('UNKNOWN_OPTION');
  if (options.experimental !== true) throw new Error('NATIVE_VALIDATION_REQUIRED');
  const models: unknown = options.models;
  if (!Array.isArray(models) || !models.length || models.length > 10)
    throw new Error('INVALID_MODEL_POOL');
  const pool = models.map(
    (model: unknown) => parseRequest({ instructions: 'validate', tools: 'readonly', model }).model,
  );
  if (new Set(pool).size !== pool.length) throw new Error('DUPLICATE_MODEL');
  const timeoutMs: unknown = options.timeoutMs ?? 300000;
  if (
    typeof timeoutMs !== 'number' ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1000 ||
    timeoutMs > 900000
  )
    throw new Error('INVALID_TIMEOUT');
  return { models: pool, timeoutMs };
}

// Restrict, never widen, the ordered agent + session policy. Only exact action
// names and universal '*' are supported. Resource patterns are preserved verbatim.
// Unknown partial action patterns fail closed rather than guessing native semantics.
export function projectPermissions(profile: Profile, parent: readonly Rule[]): Rule[] {
  if (parent.some(({ action }) => action !== '*' && !/^[a-z0-9_-]+$/.test(action)))
    throw new Error('UNSUPPORTED_PARENT_ACTION_PATTERN');
  const actions = profile === 'readonly' ? ['read'] : ['read', 'edit'];
  const rules: Rule[] = [{ ...denyAll }];
  for (const action of actions) {
    rules.push({ action, resource: '*', effect: 'ask' });
    for (const rule of parent) {
      if (rule.action === '*' || rule.action === action) rules.push({ ...rule, action });
    }
  }
  return rules;
}

export function prompt(request: Request) {
  return [
    'Execute only this delegated task. Report findings, changed files, checks and blockers concisely. Do not claim unrun checks passed.',
    'Objective and constraints:\n' + request.instructions,
    request.context ? 'Task context:\n' + request.context : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function status(outcome: unknown, aborted: boolean, timedOut: boolean) {
  if (timedOut) return 'timed_out';
  if (aborted || outcome === 'interrupted') return 'cancelled';
  return outcome === 'succeeded' ? 'completed' : 'failed';
}

export class Admission {
  private readers = 0;
  private writer = false;
  private poisoned?: Profile;

  acquire(profile: Profile) {
    if (
      this.poisoned ||
      this.writer ||
      (profile === 'workspace' && this.readers > 0) ||
      (profile === 'readonly' && this.readers >= 2)
    )
      throw new Error('DELEGATION_BUSY_OR_UNSAFE');
    if (profile === 'workspace') this.writer = true;
    else this.readers++;
    let released = false;
    return (safe: boolean) => {
      if (released) return;
      released = true;
      if (!safe) this.poisoned = profile;
      if (profile === 'workspace') this.writer = false;
      else this.readers--;
    };
  }

  get active() {
    // Unknown readonly cleanup blocks new delegations, not direct mutations.
    // Unknown writer cleanup must continue to exclude conflicting mutations.
    return this.writer || this.readers > 0 || this.poisoned === 'workspace';
  }
}

// Take a thunk so an already-aborted call cannot start a side effect.
export async function abortable<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return operation();
      })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}
