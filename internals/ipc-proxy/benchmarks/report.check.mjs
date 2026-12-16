import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csv, median, summarize } from './report.mjs';

function fixture() {
  const metadata = {
    scenarios: [{ name: 'small' }],
    config: {
      concurrency: [1],
      ipc: [true],
      connections: ['keepalive'],
      modes: ['direct', 'legacy'],
      repeats: 2,
    },
  };
  const samples = [];
  for (const [repeat, direct] of [
    [1, 100],
    [2, 1000],
  ]) {
    for (const mode of metadata.config.modes) {
      const value = direct + (mode === 'legacy' ? 100 : 0);
      const latency = {
        meanUs: value,
        p50Us: value,
        p95Us: value,
        p99Us: value,
      };
      samples.push({
        type: 'result',
        valid: true,
        scenario: 'small',
        concurrency: 1,
        ipc: true,
        connections: 'keepalive',
        mode,
        repeat,
        requests: 100,
        errors: 0,
        requestsPerSecond: mode === 'direct' ? 1000 : 800,
        latency,
        ttfb: latency,
        ...(mode === 'legacy'
          ? {
              proxy: {
                cpuUsPerRequest: 3,
                bytesPerRequest: 1024,
                allocsPerRequest: 20,
              },
            }
          : {}),
      });
    }
  }
  return { metadata, samples };
}

test('medians do not mutate samples and reject non-finite values', () => {
  const values = [7, 1, 4];
  assert.equal(median(values), 4);
  assert.deepEqual(values, [7, 1, 4]);
  assert.equal(median([1, 3]), 2);
  assert.throws(() => median([]));
  assert.throws(() => median([Infinity]));
  assert.throws(() => median([NaN]));
});

test('overhead uses paired repeats, not percentages derived from aggregate medians', () => {
  const { metadata, samples } = fixture();
  const rows = summarize(samples, metadata);
  const direct = rows.find(row => row.mode === 'direct');
  const legacy = rows.find(row => row.mode === 'legacy');
  assert.equal(legacy.latency.meanUs, 650);
  assert.equal(legacy.vsDirect.meanLatencyUs, 100);
  assert.ok(Math.abs(legacy.vsDirect.meanLatencyPercent - 55) < 1e-10);
  assert.ok(Math.abs(legacy.vsDirect.throughputPercent + 20) < 1e-10);
  assert.equal(legacy.proxyCPUUsPerRequest, 3);
  assert.equal(direct.proxyCPUUsPerRequest, null);
  assert.equal(direct.vsDirect.meanTTFBUs, 0);
});

test('incomplete, duplicate, failed and zero-request samples never produce a summary', () => {
  for (const modify of [
    rows => rows.pop(),
    rows => {
      rows[3] = rows[1];
    },
    rows => {
      rows[0].valid = false;
    },
    rows => {
      rows[0].errors = 1;
    },
    rows => {
      rows[0].requests = 0;
    },
    rows => {
      rows[0].requestsPerSecond = 0;
    },
    rows => {
      rows[0].requestsPerSecond = NaN;
    },
    rows => {
      rows[0].latency.p99Us = Infinity;
    },
    rows => {
      rows[0].mode = 'mislabeled';
    },
    rows => {
      rows[0].repeat = 10;
    },
  ]) {
    const { metadata, samples } = fixture();
    modify(samples);
    assert.throws(() => summarize(samples, metadata));
  }
});

test('single-mode runs leave unavailable baselines empty and CSV quotes text', () => {
  const { metadata, samples } = fixture();
  metadata.config.modes = ['legacy'];
  metadata.scenarios[0].name = 'small,"quoted"';
  const selected = samples.filter(row => row.mode === 'legacy');
  for (const sample of selected) sample.scenario = metadata.scenarios[0].name;
  const rows = summarize(selected, metadata);
  assert.equal(rows[0].vsDirect, null);
  const text = csv(rows);
  assert.ok(text.startsWith('scenario,concurrency,'));
  assert.ok(text.includes('"small,""quoted"""'));
  assert.equal(text.trimEnd().split('\n').length, 2);
});
