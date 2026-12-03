import { expect, test } from 'bun:test';
import { Admission, abortable, parseOptions, parseRequest, projectPermissions, status } from './core';

const valid = { instructions: 'Inspect the module', context: 'src/', model: 'provider/model', tools: 'readonly' };
test('validates input without coercion or ignored fields', () => {
  expect(parseRequest(valid)).toEqual(valid);
  for (const input of [null, [], { ...valid, tools: 'shell' }, { ...valid, model: 'unknown' }, { ...valid, context: 1 }, { ...valid, extra: true }, { ...valid, instructions: ' ' }])
    expect(() => parseRequest(input)).toThrow();
});
test('requires explicit experimental opt-in and unique models', () => {
  expect(() => parseOptions({ models: ['p/m'] })).toThrow();
  expect(() => parseOptions({ experimental: true, models: ['p/m', 'p/m'] })).toThrow();
  expect(parseOptions({ experimental: true, models: ['p/m'] }).timeoutMs).toBe(300000);
});
test('preserves ordered parent resource restrictions and excludes other actions', () => {
  const parent = [
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'read', resource: '*.env', effect: 'deny' },
    { action: 'edit', resource: 'src/*', effect: 'ask' },
  ] as const;
  expect(projectPermissions('readonly', parent)).toEqual([
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: '*', effect: 'ask' },
    { action: 'read', resource: '*', effect: 'allow' },
    { action: 'read', resource: '*.env', effect: 'deny' },
  ]);
  expect(projectPermissions('workspace', parent).at(-1)).toEqual(parent[2]);
  expect(() => projectPermissions('readonly', [{ action: 'r*', resource: '*', effect: 'deny' }])).toThrow();
});
test('two readers, exclusive writer, quarantine after unknown cleanup', () => {
  const admission = new Admission();
  const first = admission.acquire('readonly');
  const second = admission.acquire('readonly');
  expect(() => admission.acquire('readonly')).toThrow();
  expect(() => admission.acquire('workspace')).toThrow();
  first(true); second(true);
  const writer = admission.acquire('workspace');
  expect(() => admission.acquire('readonly')).toThrow();
  writer(false);
  expect(() => admission.acquire('readonly')).toThrow();
});
test('maps native terminal outcomes without claiming semantic success', () => {
  expect(status('succeeded', false, false)).toBe('completed');
  expect(status('failed', false, false)).toBe('failed');
  expect(status(undefined, false, false)).toBe('failed');
  expect(status('interrupted', false, false)).toBe('cancelled');
  expect(status('succeeded', true, true)).toBe('timed_out');
});
test('abortable settles on cancellation even if transport never resolves', async () => {
  const controller = new AbortController();
  const task = abortable(new Promise(() => {}), controller.signal);
  controller.abort(new Error('cancelled'));
  await expect(task).rejects.toThrow('cancelled');
});
