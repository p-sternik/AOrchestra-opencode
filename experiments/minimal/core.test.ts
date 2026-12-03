import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  Admission,
  abortable,
  parseOptions,
  parseRequest,
  projectPermissions,
  prompt,
  status,
} from './core.ts';

const valid = {
  instructions: 'Inspect the module',
  context: 'src/',
  model: 'provider/model',
  tools: 'readonly',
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
  assert.deepEqual(projectPermissions('readonly', parent), [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: '*', effect: 'ask' },
    { action: 'read', resource: '*', effect: 'allow' },
    { action: 'read', resource: '*.env', effect: 'deny' },
  ]);
  assert.deepEqual(projectPermissions('workspace', parent).at(-1), parent[2]);
  assert.throws(() =>
    projectPermissions('readonly', [{ action: 'r*', resource: '*', effect: 'deny' }]),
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
  const readonly = projectPermissions('readonly', parent);
  assert.deepEqual(readonly.at(-1), parent[2]);
  assert.ok(readonly.every((rule) => rule.action === '*' || rule.action === 'read'));
  const workspace = projectPermissions('workspace', parent);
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
