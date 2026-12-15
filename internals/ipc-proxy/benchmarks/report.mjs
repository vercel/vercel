export function median(values) {
  if (!values.length || values.some(value => !Number.isFinite(value))) {
    throw new Error('Expected nonempty, finite benchmark samples');
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function key(row, mode = row.mode) {
  return JSON.stringify([
    row.scenario,
    row.concurrency,
    row.ipc,
    row.connections,
    mode,
  ]);
}

function comparison(samples, baselines) {
  if (!baselines) return null;
  const pairs = samples.map(sample => {
    const baseline = baselines.find(row => row.repeat === sample.repeat);
    if (!baseline) throw new Error('Missing paired baseline repeat');
    return { sample, baseline };
  });
  const difference = read =>
    median(pairs.map(({ sample, baseline }) => read(sample) - read(baseline)));
  const percent = read => {
    if (pairs.some(({ baseline }) => read(baseline) <= 0)) return null;
    return median(
      pairs.map(
        ({ sample, baseline }) => (read(sample) / read(baseline) - 1) * 100
      )
    );
  };
  return {
    meanLatencyUs: difference(row => row.latency.meanUs),
    meanLatencyPercent: percent(row => row.latency.meanUs),
    p50LatencyUs: difference(row => row.latency.p50Us),
    p99LatencyUs: difference(row => row.latency.p99Us),
    meanTTFBUs: difference(row => row.ttfb.meanUs),
    meanTTFBPercent: percent(row => row.ttfb.meanUs),
    p99TTFBUs: difference(row => row.ttfb.p99Us),
    throughputPercent: percent(row => row.requestsPerSecond),
  };
}

export function summarize(samples, metadata) {
  const groups = new Map();
  const config = metadata.config;
  for (const row of samples) {
    const timings = ['latency', 'ttfb'].flatMap(field =>
      ['meanUs', 'p50Us', 'p95Us', 'p99Us'].map(metric => row[field]?.[metric])
    );
    if (
      !row.valid ||
      row.errors !== 0 ||
      !Number.isSafeInteger(row.requests) ||
      row.requests <= 0 ||
      !Number.isFinite(row.requestsPerSecond) ||
      row.requestsPerSecond <= 0 ||
      timings.some(value => !Number.isFinite(value) || value < 0)
    ) {
      throw new Error('Refusing to summarize an invalid benchmark sample');
    }
    if (
      !metadata.scenarios.some(scenario => scenario.name === row.scenario) ||
      !config.concurrency.includes(row.concurrency) ||
      !config.ipc.includes(row.ipc) ||
      !config.connections.includes(row.connections) ||
      !config.modes.includes(row.mode) ||
      !Number.isInteger(row.repeat) ||
      row.repeat < 1 ||
      row.repeat > config.repeats
    )
      throw new Error('Unexpected benchmark matrix cell');
    const id = key(row);
    if (!groups.has(id)) groups.set(id, []);
    const group = groups.get(id);
    if (group.some(other => other.repeat === row.repeat))
      throw new Error('Duplicate benchmark sample');
    group.push(row);
  }
  const expected =
    metadata.scenarios.length *
    config.concurrency.length *
    config.ipc.length *
    config.connections.length *
    config.modes.length *
    config.repeats;
  if (samples.length !== expected)
    throw new Error(
      `Incomplete benchmark matrix: ${samples.length}/${expected}`
    );
  return [...groups.values()].map(rows => {
    if (rows.length !== config.repeats)
      throw new Error('Incomplete benchmark repeats');
    const row = rows[0];
    const readMedian = read => median(rows.map(read));
    const latency = field =>
      Object.fromEntries(
        ['meanUs', 'p50Us', 'p95Us', 'p99Us'].map(metric => [
          metric,
          readMedian(sample => sample[field][metric]),
        ])
      );
    return {
      scenario: row.scenario,
      concurrency: row.concurrency,
      ipc: row.ipc,
      connections: row.connections,
      mode: row.mode,
      samples: rows.length,
      requestsPerSecond: readMedian(sample => sample.requestsPerSecond),
      minRequestsPerSecond: Math.min(
        ...rows.map(sample => sample.requestsPerSecond)
      ),
      maxRequestsPerSecond: Math.max(
        ...rows.map(sample => sample.requestsPerSecond)
      ),
      latency: latency('latency'),
      ttfb: latency('ttfb'),
      proxyCPUUsPerRequest: rows.every(
        sample => sample.proxy?.cpuUsPerRequest != null
      )
        ? readMedian(sample => sample.proxy.cpuUsPerRequest)
        : null,
      proxyBytesPerRequest: row.proxy
        ? readMedian(sample => sample.proxy.bytesPerRequest)
        : null,
      proxyAllocsPerRequest: row.proxy
        ? readMedian(sample => sample.proxy.allocsPerRequest)
        : null,
      vsDirect: comparison(rows, groups.get(key(row, 'direct'))),
      vsLegacy: comparison(rows, groups.get(key(row, 'legacy'))),
    };
  });
}

export function csv(rows) {
  const fields = {
    scenario: row => row.scenario,
    concurrency: row => row.concurrency,
    ipc: row => row.ipc,
    connections: row => row.connections,
    mode: row => row.mode,
    samples: row => row.samples,
    requests_per_second: row => row.requestsPerSecond,
    min_requests_per_second: row => row.minRequestsPerSecond,
    max_requests_per_second: row => row.maxRequestsPerSecond,
    latency_mean_us: row => row.latency.meanUs,
    latency_p50_us: row => row.latency.p50Us,
    latency_p95_us: row => row.latency.p95Us,
    latency_p99_us: row => row.latency.p99Us,
    ttfb_mean_us: row => row.ttfb.meanUs,
    ttfb_p50_us: row => row.ttfb.p50Us,
    ttfb_p95_us: row => row.ttfb.p95Us,
    ttfb_p99_us: row => row.ttfb.p99Us,
    proxy_cpu_us_per_request: row => row.proxyCPUUsPerRequest,
    proxy_bytes_per_request: row => row.proxyBytesPerRequest,
    proxy_allocs_per_request: row => row.proxyAllocsPerRequest,
    mean_latency_over_direct_us: row => row.vsDirect?.meanLatencyUs,
    mean_latency_over_direct_percent: row => row.vsDirect?.meanLatencyPercent,
    mean_ttfb_over_direct_us: row => row.vsDirect?.meanTTFBUs,
    mean_ttfb_over_direct_percent: row => row.vsDirect?.meanTTFBPercent,
    throughput_vs_legacy_percent: row => row.vsLegacy?.throughputPercent,
  };
  const csvCell = value =>
    value == null ? '' : `"${String(value).replaceAll('"', '""')}"`;
  return (
    [
      Object.keys(fields).join(','),
      ...rows.map(row =>
        Object.values(fields)
          .map(read => csvCell(read(row)))
          .join(',')
      ),
    ].join('\n') + '\n'
  );
}
