import { strict as assert } from 'node:assert';
import { performance } from 'node:perf_hooks';
import { arch, cpus, platform } from 'node:os';
import { selectTools, projectPermissions } from '../core.ts';
import * as baseline from './baseline.ts';

console.log(JSON.stringify({
  runtime: process.version,
  platform: platform(),
  arch: arch(),
  cpu: cpus()[0]?.model,
  baseline: '1bbdbefb1cd6c102f733a06045cae442251a119e',
  samples: 21,
  unit: 'milliseconds per operation (batch mean)',
}));

function compare(name, before, after, iterations) {
  assert.deepEqual(after(), before(), name);
  for (let i = 0; i < 100; i++) {
    before();
    after();
  }
  const samples = [[], []];
  for (let sample = 0; sample < 21; sample++) {
    for (const index of sample % 2 ? [1, 0] : [0, 1]) {
      const run = index === 0 ? before : after;
      const start = performance.now();
      for (let i = 0; i < iterations; i++) run();
      samples[index].push((performance.now() - start) / iterations);
    }
  }
  const stats = (values) => {
    values.sort((a, b) => a - b);
    return { medianMs: values[10], p95Ms: values[19] };
  };
  const old = stats(samples[0]);
  const current = stats(samples[1]);
  console.log(JSON.stringify({ name, baseline: old, candidate: current, speedup: old.medianMs / current.medianMs }));
}

for (const size of [10, 100, 1000, 10000]) {
  const registry = Array.from({ length: size }, (_, i) => ({
    id: 'fixture_get_' + i,
    name: 'get_' + i,
    options: { namespace: 'fixture' },
  }));
  for (const count of [0, 1, 4, 5, 8, 32].filter((n) => n <= size)) {
    const names = count ? registry.slice(-count).map((tool) => tool.id) : [];
    compare(
      'tools/' + size + '/' + count,
      () => baseline.selectTools(names, registry, ['fixture']),
      () => selectTools(names, registry, ['fixture']),
      count === 0 ? 200 : size >= 1000 ? 50 : 200,
    );
  }
}
const rules = Array.from({ length: 200 }, (_, i) => ({
  action: i % 2 ? 'fixture_*' : 'read',
  resource: 'resource-' + i,
  effect: 'deny',
}));
for (const count of [1, 8, 32]) {
  const actions = new Set(Array.from({ length: count }, (_, i) => 'fixture_get_' + i));
  compare(
    'permissions/' + count,
    () => baseline.projectPermissions(actions, rules),
    () => projectPermissions(actions, rules),
    50,
  );
}
