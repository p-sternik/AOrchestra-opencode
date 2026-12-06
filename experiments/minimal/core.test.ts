import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  Admission,
  abortable,
  mutationTools,
  parseOptions,
  parseRequest,
  projectPermissions,
  selectTools,
  prompt,
  status,
} from './core.ts';

const valid = {
  instructions: 'Inspect the module',
  context: 'src/',
  model: 'provider/model',
  tools: ['read'],
};

test('validates input without coercion or ignored fields', () => {
  assert.deepEqual(parseRequest(valid), valid);
  for (const input of [
    null,
    [],
    { ...valid, tools: 'shell' },
    { ...valid, model: 'unknown' },
    { ...valid, context: 1 },
    { ...valid, extra: true },
    { ...valid, instructions: ' ' },
  ])
    assert.throws(() => parseRequest(input));
});

test('requires explicit experimental opt-in and unique models', () => {
  assert.throws(() => parseOptions({ models: ['p/m'] }));
  assert.throws(() => parseOptions({ experimental: true, models: ['p/m', 'p/m'] }));
  assert.throws(() => parseOptions({ experimental: true, models: ['p/m'], timeoutMs: 999 }));
  assert.equal(parseOptions({ experimental: true, models: ['p/m'] }).timeoutMs, 300000);
});

test('preserves ordered parent resource restrictions and excludes other actions', () => {
  const parent = [
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'read', resource: '*.env', effect: 'deny' },
    { action: 'edit', resource: 'src/*', effect: 'ask' },
  ] as const;
  assert.deepEqual(projectPermissions(new Set(['read']), parent), [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: '*', effect: 'ask' },
    { action: 'read', resource: '*', effect: 'allow' },
    { action: 'read', resource: '*.env', effect: 'deny' },
  ]);
  assert.deepEqual(projectPermissions(new Set(['read', 'edit']), parent).at(-1), parent[2]);
  assert.equal(
    projectPermissions(new Set(['read']), [{ action: 'r*', resource: '*', effect: 'deny' }]).at(-1)
      ?.effect,
    'deny',
  );
});

test('permission projection retains explicit denies and missing actions stay closed', () => {
  const parent = [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: 'src/*', effect: 'ask' },
    { action: 'read', resource: 'src/private/*', effect: 'deny' },
    { action: 'edit', resource: 'src/*', effect: 'allow' },
    { action: 'edit', resource: 'src/private/*', effect: 'deny' },
  ] as const;
  const readonly = projectPermissions(new Set(['read']), parent);
  assert.deepEqual(readonly.at(-1), parent[2]);
  assert.ok(readonly.every((rule) => rule.action === '*' || rule.action === 'read'));
  const workspace = projectPermissions(new Set(['read', 'edit']), parent);
  assert.deepEqual(workspace.at(-1), parent[4]);
  assert.ok(workspace.every((rule) => ['*', 'read', 'edit'].includes(rule.action)));
});

test('two readers, exclusive writer, quarantine after unknown cleanup', () => {
  const admission = new Admission();
  const first = admission.acquire('readonly');
  const second = admission.acquire('readonly');
  assert.throws(() => admission.acquire('readonly'));
  assert.throws(() => admission.acquire('workspace'));
  first(true);
  first(true);
  second(true);
  assert.equal(admission.active, false);
  const writer = admission.acquire('workspace');
  assert.throws(() => admission.acquire('readonly'));
  writer(false);
  assert.throws(() => admission.acquire('readonly'));
});

test('maps native terminal outcomes without claiming semantic success', () => {
  assert.equal(status('succeeded', false, false), 'completed');
  assert.equal(status('failed', false, false), 'failed');
  assert.equal(status(undefined, false, false), 'failed');
  assert.equal(status('interrupted', false, false), 'cancelled');
  assert.equal(status('succeeded', true, true), 'timed_out');
});

test('abortable settles on cancellation even if transport never resolves', async () => {
  const controller = new AbortController();
  const task = abortable(() => new Promise(() => {}), controller.signal);
  controller.abort(new Error('cancelled'));
  await assert.rejects(task, /cancelled/);
  await assert.rejects(
    abortable(() => Promise.resolve('late'), controller.signal),
    /cancelled/,
  );
  assert.equal(
    await abortable(() => Promise.resolve('done'), new AbortController().signal),
    'done',
  );
});

test('prompt contains only the supplied task and bounded context', () => {
  const text = prompt(parseRequest(valid));
  assert.ok(text.includes(valid.instructions));
  assert.ok(text.includes(valid.context));
  assert.ok(!text.includes(valid.model));
  assert.ok(!prompt(parseRequest({ ...valid, context: undefined })).includes('Task context:'));
});

test('unknown readonly cleanup does not disable direct work but still quarantines delegation', () => {
  const admission = new Admission();
  admission.acquire('readonly')(false);
  assert.equal(admission.active, false);
  assert.throws(() => admission.acquire('readonly'));
  assert.throws(() => admission.acquire('workspace'));
});

test('unknown writer cleanup continues to block conflicting direct operations', () => {
  const admission = new Admission();
  admission.acquire('workspace')(false);
  assert.equal(admission.active, true);
  assert.throws(() => admission.acquire('readonly'));
});

test('cancellation before dispatch does not invoke a side-effecting operation', async () => {
  let invoked = false;
  const controller = new AbortController();
  const operation = async () => {
    invoked = true;
  };
  controller.abort(new Error('cancelled'));
  await assert.rejects(abortable(operation, controller.signal), /cancelled/);
  assert.equal(invoked, false);
  const next = new AbortController();
  const queued = abortable(operation, next.signal);
  next.abort(new Error('cancelled'));
  await assert.rejects(queued, /cancelled/);
  assert.equal(invoked, false);
});

test('cancellation releases the caller even when an admitted operation never settles', async () => {
  const controller = new AbortController();
  let invoked = false;
  const task = abortable(() => {
    invoked = true;
    return new Promise(() => {});
  }, controller.signal);
  await Promise.resolve();
  assert.equal(invoked, true);
  controller.abort(new Error('cancelled'));
  await assert.rejects(task, /cancelled/);
});

test('select exact native and MCP tools; aliases cannot duplicate authority', () => {
  const registry = [
    { id: 'read', name: 'read' },
    { id: 'write', name: 'write', options: { permission: 'edit' } },
    { id: 'edit', name: 'edit', options: { permission: 'edit' } },
    { id: 'fixture_lookup', name: 'lookup', options: { namespace: 'fixture' } },
    { id: 'fixture_mutate', name: 'mutate', options: { namespace: 'fixture' } },
    { id: 'other_lookup', name: 'lookup', options: { namespace: 'other' } },
    { id: 'shell', name: 'shell' },
  ];
  const read = selectTools(['read'], registry, ['fixture']);
  assert.deepEqual([...read.ids], ['read']);
  assert.deepEqual([...read.actions], ['read']);
  assert.equal(read.mode, 'readonly');
  const write = selectTools(['write'], registry, ['fixture']);
  assert.deepEqual([...write.ids], ['write']);
  assert.deepEqual([...write.actions], ['edit']);
  assert.equal(write.mode, 'workspace');
  const mcp = selectTools(['fixture.lookup'], registry, ['fixture']);
  assert.deepEqual([...mcp.ids], ['fixture_lookup']);
  assert.deepEqual([...mcp.actions], ['fixture_lookup']);
  assert.equal(mcp.mode, 'workspace');
  assert.equal(mcp.remote, true);
  assert.throws(() => selectTools(['fixture.lookup', 'fixture_lookup'], registry, ['fixture']));
  assert.throws(() => selectTools(['other_lookup'], registry, ['fixture']));
  assert.throws(() => selectTools(['fixture_lookup'], registry, ['fixture', 'fixture']));
  assert.throws(() => selectTools(['shell'], registry, ['fixture']));
  assert.throws(() => selectTools(['unknown'], registry, ['fixture']));
  assert.deepEqual([...selectTools([], registry, []).actions], []);
});

test('project MCP wildcard and exact action rules in native precedence order', () => {
  const parent = [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'jira_*', resource: '*', effect: 'ask' },
    { action: 'jira_get_issu?', resource: '*', effect: 'allow' },
    { action: 'jira_update_*', resource: '*', effect: 'deny' },
    { action: 'jira_get_issue', resource: '*', effect: 'deny' },
  ] as const;
  const projected = projectPermissions(
    new Set(['jira_get_issue', 'jira_search', 'jira_update_issue']),
    parent,
  );
  assert.equal(projected.filter((rule) => rule.action === 'jira_get_issue').at(-1)?.effect, 'deny');
  assert.equal(projected.filter((rule) => rule.action === 'jira_search').at(-1)?.effect, 'ask');
  assert.equal(
    projected.filter((rule) => rule.action === 'jira_update_issue').at(-1)?.effect,
    'deny',
  );
  assert.ok(!projected.some((rule) => rule.action === 'jira_*'));
});

test('accept configured reasoning variants and reject invalid tool selections', () => {
  assert.equal(parseRequest({ ...valid, model: 'p/m#high', tools: [] }).model, 'p/m#high');
  for (const tools of ['readonly', ['read', 'read'], ['*'], ['a.b.c'], [1]]) {
    assert.throws(() => parseRequest({ ...valid, tools }));
  }
});

test('native model-specific mutation leaves remain compatible', () => {
  assert.deepEqual(mutationTools({ id: 'gpt-5', modelID: 'gpt-5' }), ['patch']);
  assert.deepEqual(mutationTools({ id: 'alias', modelID: 'gpt-5.4' }), ['patch']);
  assert.deepEqual(mutationTools({ id: 'gpt-4.1', modelID: 'gpt-4.1' }), ['edit', 'write']);
  assert.deepEqual(mutationTools({ id: 'gpt-oss', modelID: 'gpt-oss' }), ['edit', 'write']);
  assert.deepEqual(mutationTools({ id: 'claude-sonnet', modelID: 'claude-sonnet' }), [
    'edit',
    'write',
  ]);
});

test('reject sparse tool and model arrays at the untrusted boundary', () => {
  assert.throws(() => parseRequest({ ...valid, tools: Array(1) }), /INVALID_TOOLS/);
  assert.throws(() => parseOptions({ experimental: true, models: Array(1).concat('p/m') }));
  assert.throws(() => parseOptions({ experimental: true, models: Array(1) }));
});

test('exhaustive short admission traces preserve exclusion and quarantine', () => {
  // 6^5 traces; the independent reference state tracks individual leases.
  for (let trace = 0; trace < 6 ** 5; trace++) {
    const admission = new Admission();
    const leases: { mode: 'readonly' | 'workspace'; release: (safe: boolean) => void }[] = [];
    let live: number[] = [];
    let poisoned = false;
    let unsafeWriter = false;
    let digits = trace;
    for (let step = 0; step < 5; step++) {
      const op = digits % 6;
      digits = Math.floor(digits / 6);
      if (op < 2) {
        const mode = op === 0 ? 'readonly' : 'workspace';
        const allowed =
          !poisoned &&
          !live.some((i) => leases[i].mode === 'workspace') &&
          (mode === 'workspace' ? live.length === 0 : live.length < 2);
        if (allowed) {
          const release = admission.acquire(mode);
          live.push(leases.length);
          leases.push({ mode, release });
        } else assert.throws(() => admission.acquire(mode), /DELEGATION_BUSY_OR_UNSAFE/);
      } else if (leases.length) {
        const index = op < 4 ? 0 : leases.length - 1;
        const safe = op % 2 === 0;
        leases[index].release(safe);
        if (live.includes(index)) {
          live = live.filter((i) => i !== index);
          if (!safe) {
            poisoned = true;
            unsafeWriter ||= leases[index].mode === 'workspace';
          }
        }
      }
      assert.equal(admission.active, live.length > 0 || unsafeWriter, 'trace ' + trace);
    }
  }
});

test('permission projection preserves every matching rule in original order', () => {
  const effects = ['allow', 'ask', 'deny'] as const;
  const patterns = ['*', 'read', 'r*', 'r?ad', 'edit', 'mcp_*', 'mcp_get', 'other'];
  const actions = ['read', 'edit', 'mcp_get', 'mcp_put'];
  const expected = [
    [true, true, true, true],
    [true, false, false, false],
    [true, false, false, false],
    [true, false, false, false],
    [false, true, false, false],
    [false, false, true, true],
    [false, false, true, false],
    [false, false, false, false],
  ];
  for (let a = 0; a < 16; a++) {
    const selected = actions.filter((_, i) => a & (1 << i));
    for (let shift = 0; shift < 3; shift++) {
      const parent = patterns.map((action, i) => ({
        action,
        resource: 'resource-' + i,
        effect: effects[(i + shift) % 3],
      }));
      assert.deepEqual(projectPermissions(new Set(selected), parent), [
        { action: '*', resource: '*', effect: 'deny' },
        ...selected.flatMap((action) => [
          { action, resource: '*', effect: 'ask' },
          ...parent
            .filter((_, i) => expected[i][actions.indexOf(action)])
            .map((rule) => ({ ...rule, action })),
        ]),
      ]);
    }
  }
});

test('tool selection fails closed on registry and normalized namespace collisions', () => {
  const first = { id: 'mcp_get', name: 'get', options: { namespace: 'mcp' } };
  const native = { id: 'read', name: 'read' };
  const aliasCollision = { id: 'mcp.get', name: 'other' };
  for (const registry of [
    [first, first],
    [first, aliasCollision],
    [aliasCollision, first],
  ]) {
    assert.throws(() => selectTools(['mcp.get'], registry, ['mcp']), /AMBIGUOUS/);
  }
  assert.throws(() => selectTools(['read'], [native, native], []), /AMBIGUOUS/);
  const normalized = { id: 'a_b_get', name: 'get', options: { namespace: 'a_b' } };
  assert.throws(() => selectTools(['a_b.get'], [normalized], ['a.b', 'a_b']), /UNSUPPORTED/);
  for (const registry of [
    [native, first],
    [first, native],
  ]) {
    assert.deepEqual(
      [...selectTools(['mcp.get', 'read'], registry, ['mcp']).ids],
      ['mcp_get', 'read'],
    );
  }
});

test('indexed selection rejects ambiguous aliases and preserves request order', () => {
  const registry = Array.from({ length: 8 }, (_, i) => ({
    id: 'fixture_get_' + i,
    name: 'get_' + i,
    options: { namespace: 'fixture' },
  }));
  const requested = registry
    .slice(0, 5)
    .map((tool) => tool.id)
    .reverse();
  assert.deepEqual([...selectTools(requested, registry, ['fixture']).ids], requested);
  assert.throws(() => selectTools(requested, [...registry, registry[0]], ['fixture']), /AMBIGUOUS/);
});

test('parallel reads settle on cancellation even when both transports hang', async () => {
  const controller = new AbortController();
  let started = 0;
  const read = () => {
    started++;
    return new Promise<never>(() => {});
  };
  const pending = Promise.all([
    abortable(read, controller.signal),
    abortable(read, controller.signal),
  ]);
  await Promise.resolve();
  assert.equal(started, 2);
  const reason = new Error('preflight cancelled');
  controller.abort(reason);
  await assert.rejects(pending, (error) => error === reason);
});

test('abort removes the listener even if the underlying transport never settles', async () => {
  const controller = new AbortController();
  const signal = controller.signal;
  let removed = 0;
  const remove = signal.removeEventListener.bind(signal);
  signal.removeEventListener = (...args: Parameters<typeof remove>) => {
    removed++;
    return remove(...args);
  };
  const pending = abortable(() => new Promise<never>(() => {}), signal);
  await Promise.resolve();
  controller.abort(new Error('cancelled'));
  await assert.rejects(pending, /cancelled/);
  assert.equal(removed, 1);
});

test('late transport rejection does not replace the original cancellation', async () => {
  const controller = new AbortController();
  let rejectTransport!: (reason: Error) => void;
  const pending = abortable(
    () =>
      new Promise<never>((_, reject) => {
        rejectTransport = reject;
      }),
    controller.signal,
  );
  await Promise.resolve();
  const reason = new Error('cancelled');
  controller.abort(reason);
  rejectTransport(new Error('late transport failure'));
  await assert.rejects(pending, (error) => error === reason);
});
