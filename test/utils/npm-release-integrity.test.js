const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = globalThis.test || require('node:test').test;
const load = import('../../utils/npm-release-integrity.mjs');

const bytes = Buffer.from('frozen bytes');
const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
const publishedAt = '2026-12-11T00:00:00.000Z';
const registry = 'https://registry.npmjs.org';

function fixture(name = '@vercel/sample', version = '1.2.3') {
  const calls = [];
  const pkg = {
    name,
    version,
    size: bytes.length,
    integrity,
    tarball: 'private-file.tgz',
  };
  const manifest = { sourceSha: 'private-head', packages: [pkg] };
  const entry = {
    name,
    version,
    _npmUser: {
      trustedPublisher: { id: 'github', oidcConfigId: 'private-id' },
    },
    dist: {
      integrity,
      tarball: `${registry}/${name}/-/${name.split('/').at(-1)}-${version}.tgz`,
    },
  };
  const doc = {
    name,
    versions: { [version]: entry },
    time: { [version]: publishedAt },
  };
  async function run(options = {}, body = bytes) {
    const { verifyNpmTarballs } = await load;
    return verifyNpmTarballs(manifest, {
      ...options,
      async fetchImpl(url, init) {
        calls.push(url);
        assert.equal(init.redirect, 'error');
        assert.equal(init.method ?? 'GET', 'GET');
        if (url.endsWith('.tgz')) return new Response(body);
        assert.deepEqual(init.headers, { Accept: 'application/json' });
        return Response.json(doc);
      },
    });
  }
  return { manifest, pkg, entry, doc, calls, run };
}

test('checks a library release and its snapshot with one full registry read', async () => {
  const { manifest, pkg, entry, doc, calls, run } = fixture();
  const version = '1.2.3-snapshot-123456abcdef';
  manifest.packages.push({ ...pkg, version });
  doc.versions[version] = { ...entry, version };
  doc.time[version] = publishedAt;
  const result = await run();
  assert.deepEqual(calls, [registry + '/@vercel%2fsample']);
  assert.deepEqual(
    result,
    [pkg.version, version].map(v => ({
      name: pkg.name,
      version: v,
      integrity,
      publishedAt,
      source: 'release-manifest',
    }))
  );
});

test('checks served bytes on request and omits private fields', async () => {
  const { entry, calls, run } = fixture('sample');
  entry._npmUser.approver = { name: 'reviewer', email: 'private@example.com' };
  const result = await run({ download: true });
  assert.deepEqual(calls, [
    registry + '/sample',
    registry + '/sample/-/sample-1.2.3.tgz',
  ]);
  assert.doesNotMatch(JSON.stringify(result), /private|reviewer/);
});

for (const [why, change] of [
  ['duplicate version', { version: '1.2.3' }],
  [
    'conflicting version',
    { version: '1.2.3', integrity: 'sha512-' + 'A'.repeat(86) + '==' },
  ],
  ['invalid digest', { integrity: 'sha512-no' }],
  ['unknown size', { size: undefined }],
  ['invalid name', { name: '../demo' }],
  ['internal name', { name: '@vercel-internals/core' }],
  ['unresolved version', { version: 'latest' }],
]) {
  test(`rejects ${why} before any network access`, async () => {
    const { manifest, pkg, calls, run } = fixture();
    manifest.packages.push({ ...pkg, version: '1.2.4', ...change });
    await assert.rejects(run());
    assert.deepEqual(calls, []);
  });
}

for (const [why, mutate, expected] of [
  [
    'wrong package',
    ({ doc }) => {
      doc.name = 'other';
    },
    /Wrong registry document/,
  ],
  [
    'wrong version',
    ({ entry }) => {
      entry.version = '0.0.0';
    },
    /wrong registry version/,
  ],
  [
    'missing version',
    ({ doc }) => {
      doc.versions = {};
    },
    /Missing or wrong/,
  ],
  [
    'wrong entry',
    ({ entry }) => {
      entry.name = 'other';
    },
    /wrong registry version/,
  ],
  [
    'missing timestamp',
    ({ doc }) => {
      doc.time = {};
    },
    /publication time/,
  ],
  [
    'invalid timestamp',
    ({ doc, pkg }) => {
      doc.time[pkg.version] = '0';
    },
    /publication time/,
  ],
  [
    'different digest',
    ({ entry }) => {
      entry.dist.integrity = 'other';
    },
    /Registry hash mismatch/,
  ],
  [
    'other publisher',
    ({ entry }) => {
      entry._npmUser.trustedPublisher.id = 'other';
    },
    /Missing GitHub publisher/,
  ],
  [
    'unexpected tarball',
    ({ entry }) => {
      entry.dist.tarball = 'https://example.org/file.tgz';
    },
    /Unexpected tarball URL/,
  ],
]) {
  test(`rejects ${why} without fetching a tarball`, async () => {
    const f = fixture();
    mutate(f);
    await assert.rejects(f.run({ download: true }), expected);
    assert.equal(f.calls.length, 1);
  });
}

for (const [body, expected] of [
  ['changed data', /Tarball hash mismatch/],
  ['short', /Wrong tarball size/],
  ['larger than expected', /Tarball too large/],
]) {
  test(`rejects incorrect tarball bytes even if registry metadata matches (${body})`, async () => {
    const { run } = fixture();
    await assert.rejects(run({ download: true }, body), expected);
  });
}

test('a failed lookup cannot produce a partial report', async () => {
  const { verifyNpmTarballs } = await load;
  const a = fixture('vercel');
  const b = fixture();
  const manifest = { packages: [a.pkg, b.pkg] };
  for (const status of [404, 503]) {
    await assert.rejects(
      verifyNpmTarballs(manifest, {
        fetchImpl: async url =>
          url === registry + '/vercel'
            ? Response.json(a.doc)
            : new Response(null, { status }),
      }),
      new RegExp('Registry HTTP ' + status)
    );
  }
});

test('identifies a failed registry read without printing the underlying response', async () => {
  const { verifyNpmTarballs } = await load;
  const { manifest } = fixture();
  await assert.rejects(
    verifyNpmTarballs(manifest, {
      async fetchImpl() {
        throw new Error('private detail', { cause: { code: 'ENOTFOUND' } });
      },
    }),
    {
      message:
        'Cannot read https://registry.npmjs.org/@vercel%2fsample (ENOTFOUND)',
    }
  );
});

test('requires a complete HTTP response when downloading a tarball', async () => {
  const { verifyNpmTarballs } = await load;
  const { manifest, entry, doc } = fixture();
  entry._npmUser.approver = { name: 'reviewer' };
  await assert.rejects(
    verifyNpmTarballs(manifest, {
      download: true,
      fetchImpl: async url =>
        url.endsWith('.tgz')
          ? new Response(bytes, { status: 206 })
          : Response.json(doc),
    }),
    /Tarball HTTP 206/
  );
});

test('a partial release checks only confirmed rows from the same manifest', async () => {
  const { manifest, pkg, calls, run } = fixture();
  manifest.packages.push({ ...pkg, name: 'vercel' });
  const receipt = [pkg.name, pkg.version, integrity].join('\t') + '\n';
  assert.deepEqual(await run({ receipt: '' }), []);
  for (const invalid of [
    receipt + receipt,
    receipt.trim(),
    receipt.replace(integrity, 'other'),
    receipt.replace('1.2.3', '1.2.4'),
  ]) {
    await assert.rejects(run({ receipt: invalid }), /[Rr]eceipt/);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(
    (await run({ receipt })).map(row => row.name),
    [pkg.name]
  );
  assert.deepEqual(calls, [registry + '/@vercel%2fsample']);
});

test('a Python-only release needs no registry reads', async () => {
  const { manifest, calls, run } = fixture();
  manifest.packages = [];
  assert.deepEqual(await run(), []);
  assert.deepEqual(calls, []);
});

test('waits for npm to list the version and timestamp after publication', async () => {
  const { verifyNpmTarballs } = await load;
  const { manifest, doc } = fixture();
  const responses = [
    new Response(null, { status: 404 }),
    new Response(null, { status: 503 }),
    Response.json({ ...doc, versions: {} }),
    Response.json({ ...doc, time: {} }),
    Response.json(doc),
  ];
  let waits = 0;
  const rows = await verifyNpmTarballs(manifest, {
    fetchImpl: async () => responses.shift(),
    attempts: 5,
    wait: async () => {
      waits++;
    },
  });
  assert.equal(rows.length, 1);
  assert.equal(waits, 4);
});

function interruptedResponse(
  status,
  error = new TypeError('connection closed')
) {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.error(error);
      },
    }),
    { status }
  );
}

test('a broken 503 response body does not prevent a successful retry', async () => {
  const { verifyNpmTarballs } = await load;
  const { manifest, doc } = fixture();
  const responses = [interruptedResponse(503), Response.json(doc)];
  const delays = [];
  const records = await verifyNpmTarballs(manifest, {
    attempts: 2,
    fetchImpl: async () => responses.shift(),
    wait: async ms => delays.push(ms),
  });
  assert.deepEqual(delays, [10_000]);
  assert.equal(responses.length, 0);
  assert.equal(records[0].integrity, integrity);
});

test('a broken response preserves the HTTP error and retry limit', async () => {
  const { verifyNpmTarballs } = await load;
  const { manifest } = fixture();
  for (const [status, expectedReads] of [
    [403, 1],
    [503, 2],
  ]) {
    let reads = 0;
    await assert.rejects(
      verifyNpmTarballs(manifest, {
        attempts: 2,
        fetchImpl: async () => {
          reads++;
          return interruptedResponse(status);
        },
        wait: async () => {},
      }),
      new RegExp(`Registry HTTP ${status}`)
    );
    assert.equal(reads, expectedReads);
  }
});

test('limits retries and stops immediately on conflicting evidence', async () => {
  const { verifyNpmTarballs } = await load;
  const { manifest, entry, run, doc } = fixture();
  let waits = 0;
  const options = {
    attempts: 3,
    wait: async () => {
      waits++;
    },
  };
  await assert.rejects(
    verifyNpmTarballs(manifest, {
      ...options,
      fetchImpl: async () => new Response(null, { status: 429 }),
    }),
    /Registry HTTP 429/
  );
  assert.equal(waits, 2);
  entry.dist.integrity = 'other';
  doc.time = {};
  await assert.rejects(run(options), /hash mismatch/);
  assert.equal(waits, 2);
});

test('a disconnect or timeout after HTTP 200 uses the same retry limit as a failed lookup', async () => {
  const { verifyNpmTarballs } = await load;
  const { manifest, doc } = fixture();
  const responses = [
    new Response(null, { status: 503 }),
    interruptedResponse(200),
    interruptedResponse(200, new DOMException('deadline', 'TimeoutError')),
    Response.json(doc),
  ];
  const delays = [];
  const result = await verifyNpmTarballs(manifest, {
    attempts: 4,
    fetchImpl: async () => responses.shift(),
    wait: async ms => delays.push(ms),
  });
  assert.equal(result.length, 1);
  assert.deepEqual(delays, [10_000, 10_000, 10_000]);
  assert.equal(responses.length, 0);
});

test('stops after the last incomplete response without printing its contents', async () => {
  const { verifyNpmTarballs } = await load;
  const { manifest } = fixture();
  let reads = 0;
  let waits = 0;
  await assert.rejects(
    verifyNpmTarballs(manifest, {
      attempts: 2,
      fetchImpl: async () => {
        reads++;
        return new Response('{"private":"unfinished');
      },
      wait: async () => {
        waits++;
      },
    }),
    { message: 'Cannot read registry response for @vercel/sample' }
  );
  assert.equal(reads, 2);
  assert.equal(waits, 1);
});

const store = import('../../utils/store-npm-integrity.mjs');
test('validates offline and sends only the five public fields to the separate table', async () => {
  const { storeReport } = await store;
  const [row] = await fixture().run();
  const report = [
    { ...row, sourceSha: 'private' },
    { ...row, version: '1.2.2', source: 'npm-registry' },
  ];
  assert.equal(await storeReport(report), 2);
  let calls = 0;
  const count = await storeReport(report, async (sql, payload) => {
    calls++;
    assert.match(sql.join(''), /INSERT INTO npm_release_integrity/);
    assert.doesNotMatch(sql.join(''), /cli_release_notes/);
    assert.deepEqual(
      JSON.parse(payload),
      report.map(r => ({
        package_name: r.name,
        version: r.version,
        integrity,
        source: r.source,
        published_at: publishedAt,
      }))
    );
  });
  assert.equal(count, 2);
  assert.equal(calls, 1);
});

test('rejects an invalid import before writing any rows', async () => {
  const { storeReport } = await store;
  const [row] = await fixture().run();
  let calls = 0;
  const writer = () => {
    calls++;
  };
  for (const change of [
    { source: 'other' },
    { integrity: 'wrong' },
    { publishedAt: 'not a date' },
    { name: '@vercel-internals/sample' },
  ]) {
    await assert.rejects(
      storeReport([row, { ...row, version: '2.0.0', ...change }], writer)
    );
  }
  await assert.rejects(storeReport([row, row], writer), /Duplicate record/);
  await assert.rejects(storeReport([], writer), /Expected npm/);
  assert.equal(calls, 0);
  await assert.rejects(
    storeReport([row], async () => {
      throw new Error('conflicting integrity');
    }),
    /conflicting integrity/
  );
});
