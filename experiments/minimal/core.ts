export type AdmissionMode = 'readonly' | 'workspace';
export type Rule = { action: string; resource: string; effect: 'allow' | 'ask' | 'deny' };
export type Request = { instructions: string; context?: string; tools: string[]; model: string };
export type RegisteredTool = {
  id: string;
  name: string;
  options?: { namespace?: string; permission?: string };
};
export type Selection = {
  ids: ReadonlySet<string>;
  actions: ReadonlySet<string>;
  mode: AdmissionMode;
  remote: boolean;
};
const nativeActions = new Map([
  ['read', 'read'],
  ['edit', 'edit'],
  ['write', 'edit'],
  ['patch', 'edit'],
]);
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
  if (
    !Array.isArray(tools) ||
    tools.length > 32 ||
    Array.from(tools).some(
      (tool) => typeof tool !== 'string' || !/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)?$/.test(tool),
    ) ||
    new Set(tools).size !== tools.length
  )
    throw new Error('INVALID_TOOLS');
  if (typeof model !== 'string' || !/^[^\s/#]+\/[^\s#]+(?:#[^\s#]+)?$/.test(model))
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
  const pool = Array.from(models).map(
    (model: unknown) => parseRequest({ instructions: 'validate', tools: [], model }).model,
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

// Match only action names, using the pinned native Wildcard.match semantics.
// Resource evaluation, saved approvals, and managed policy stay in OpenCode.
function actionMatcher(pattern: string) {
  let escaped = pattern
    .replaceAll('\\', '/')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  if (escaped.endsWith(' .*')) escaped = escaped.slice(0, -3) + '( .*)?';
  return new RegExp('^' + escaped + '
}

export function projectPermissions(actions: ReadonlySet<string>, parent: readonly Rule[]): Rule[] {
  const rules: Rule[] = [{ ...denyAll }];
  if (!actions.size) return rules;
  const matchers = parent.map((rule) => ({ rule, matcher: actionMatcher(rule.action) }));
  for (const action of actions) {
    rules.push({ action, resource: '*', effect: 'ask' });
    for (const { rule, matcher } of matchers) {
      if (matcher.test(action)) rules.push({ ...rule, action });
    }
  }
  return rules;
}

// IDs and Code Mode qualified names are derived from the native registry, not guessed.
// Namespaces alone are not proof of MCP origin; require a connected configured server.
// Installed plugins are trusted, as in OpenCode itself.
const normalize = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, '_');
export function selectTools(
  requested: readonly string[],
  registry: readonly RegisteredTool[],
  servers: readonly string[],
): Selection {
  const ids = new Set<string>();
  const actions = new Set<string>();
  let remote = false;
  const namespaces = servers.map(normalize);
  for (const name of requested) {
    const matches = registry.filter(
      (tool) =>
        tool.id === name ||
        (tool.options?.namespace !== undefined &&
          tool.options.namespace + '.' + normalize(tool.name) === name),
    );
    if (matches.length !== 1) throw new Error('UNKNOWN_OR_AMBIGUOUS_TOOL: ' + name);
    const tool = matches[0];
    const native = nativeActions.get(tool.id);
    const namespace = tool.options?.namespace;
    const mcp =
      namespace !== undefined &&
      namespaces.filter((server) => server === namespace).length === 1 &&
      tool.id === namespace + '_' + normalize(tool.name) &&
      tool.options?.permission === undefined;
    if (native && namespace === undefined && (tool.options?.permission ?? tool.id) === native)
      actions.add(native);
    else if (mcp) {
      actions.add(tool.id);
      remote = true;
    } else throw new Error('UNSUPPORTED_DELEGATED_TOOL: ' + name);
    if (ids.has(tool.id)) throw new Error('DUPLICATE_TOOL: ' + name);
    ids.add(tool.id);
  }
  return { ids, actions, mode: remote || actions.has('edit') ? 'workspace' : 'readonly', remote };
}

// OpenCode 2.4.4 core/src/tool/model-policy.ts chooses the editing leaf by model family.
// Mirror only this pinned compatibility predicate; the runtime still owns tool visibility.
export function mutationTools(model: { id: string; modelID: string }): readonly string[] {
  const id = model.id.toLowerCase();
  const modelID = model.modelID.toLowerCase();
  const patch =
    (id.includes('gpt-') || modelID.includes('gpt-')) &&
    !id.includes('oss') &&
    !modelID.includes('oss') &&
    !id.includes('gpt-4') &&
    !modelID.includes('gpt-4');
  return patch ? ['patch'] : ['edit', 'write'];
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
  private poisoned?: AdmissionMode;

  acquire(profile: AdmissionMode) {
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
, process.platform === 'win32' ? 'si' : 's');
}

export function projectPermissions(actions: ReadonlySet<string>, parent: readonly Rule[]): Rule[] {
  const rules: Rule[] = [{ ...denyAll }];
  for (const action of actions) {
    rules.push({ action, resource: '*', effect: 'ask' });
    for (const rule of parent) {
      if (matchesAction(action, rule.action)) rules.push({ ...rule, action });
    }
  }
  return rules;
}

// IDs and Code Mode qualified names are derived from the native registry, not guessed.
// Namespaces alone are not proof of MCP origin; require a connected configured server.
// Installed plugins are trusted, as in OpenCode itself.
const normalize = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, '_');
export function selectTools(
  requested: readonly string[],
  registry: readonly RegisteredTool[],
  servers: readonly string[],
): Selection {
  const ids = new Set<string>();
  const actions = new Set<string>();
  let remote = false;
  const namespaces = servers.map(normalize);
  for (const name of requested) {
    const matches = registry.filter(
      (tool) =>
        tool.id === name ||
        (tool.options?.namespace !== undefined &&
          tool.options.namespace + '.' + normalize(tool.name) === name),
    );
    if (matches.length !== 1) throw new Error('UNKNOWN_OR_AMBIGUOUS_TOOL: ' + name);
    const tool = matches[0];
    const native = nativeActions.get(tool.id);
    const namespace = tool.options?.namespace;
    const mcp =
      namespace !== undefined &&
      namespaces.filter((server) => server === namespace).length === 1 &&
      tool.id === namespace + '_' + normalize(tool.name) &&
      tool.options?.permission === undefined;
    if (native && namespace === undefined && (tool.options?.permission ?? tool.id) === native)
      actions.add(native);
    else if (mcp) {
      actions.add(tool.id);
      remote = true;
    } else throw new Error('UNSUPPORTED_DELEGATED_TOOL: ' + name);
    if (ids.has(tool.id)) throw new Error('DUPLICATE_TOOL: ' + name);
    ids.add(tool.id);
  }
  return { ids, actions, mode: remote || actions.has('edit') ? 'workspace' : 'readonly', remote };
}

// OpenCode 2.4.4 core/src/tool/model-policy.ts chooses the editing leaf by model family.
// Mirror only this pinned compatibility predicate; the runtime still owns tool visibility.
export function mutationTools(model: { id: string; modelID: string }): readonly string[] {
  const id = model.id.toLowerCase();
  const modelID = model.modelID.toLowerCase();
  const patch =
    (id.includes('gpt-') || modelID.includes('gpt-')) &&
    !id.includes('oss') &&
    !modelID.includes('oss') &&
    !id.includes('gpt-4') &&
    !modelID.includes('gpt-4');
  return patch ? ['patch'] : ['edit', 'write'];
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
  private poisoned?: AdmissionMode;

  acquire(profile: AdmissionMode) {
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
