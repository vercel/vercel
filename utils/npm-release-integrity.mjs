// Compare a frozen npm manifest with the full registry documents.
// This command only reads public npm data. It never runs package code.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const registry = 'https://registry.npmjs.org';

async function get(fetchImpl, url, options) {
  try {
    return await fetchImpl(url, { redirect: 'error', ...options });
  } catch (error) {
    const reason = error.cause?.code ?? error.name;
    throw new Error(`Cannot read ${url} (${reason})`, { cause: error });
  }
}

export function validatePackage({ name, version, integrity }) {
  assert.match(name, /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/);
  assert(!name.startsWith('@vercel-internals/'), 'Unexpected private package');
  assert.match(
    version,
    /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/
  );
  assert.match(
    integrity,
    /^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/,
    `Invalid SHA-512 for ${name}@${version}`
  );
}

export function validatePublicationTime(publishedAt, id) {
  assert(
    typeof publishedAt === 'string' &&
      Number.isFinite(Date.parse(publishedAt)) &&
      new Date(publishedAt).toISOString() === publishedAt,
    `Missing publication time for ${id}`
  );
}

function groupPackages(packages, receipt) {
  assert(Array.isArray(packages), 'Expected npm packages');
  const selected = new Set();
  if (receipt) {
    assert(receipt.endsWith('\n'), 'Incomplete publish receipt');
    const rows = receipt.slice(0, -1).split('\n');
    for (const line of rows) selected.add(line);
    assert.equal(selected.size, rows.length, 'Duplicate receipt row');
  }
  const groups = new Map();
  const seen = new Set();
  for (const pkg of packages) {
    validatePackage(pkg);
    const { name, version, integrity, size } = pkg;
    const id = `${name}@${version}`;
    assert(
      Number.isSafeInteger(size) && size > 0,
      `Invalid tarball size for ${id}`
    );
    assert(!seen.has(id), `Duplicate package version ${id}`);
    seen.add(id);
    if (
      receipt !== undefined &&
      !selected.delete([name, version, integrity].join('\t'))
    )
      continue;
    if (!groups.has(name)) groups.set(name, new Map());
    groups.get(name).set(version, { integrity, size });
  }
  assert.equal(selected.size, 0, 'Receipt does not match the saved manifest');
  return groups;
}

// npm can list a version at the exact URL before its full history updates.
// Retry public reads only. A conflicting version or hash fails immediately.
async function registryDocument(fetchImpl, name, versions, attempts, wait) {
  const url = `${registry}/${name.replace('/', '%2f')}`;
  for (let attempt = 1; ; attempt++) {
    let response;
    let doc;
    try {
      response = await get(fetchImpl, url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
      // A connection can fail after npm sends the HTTP headers.
      if (response.status === 200) doc = await response.json();
    } catch (error) {
      if (attempt >= attempts) {
        if (!response) throw error;
        throw new Error(`Cannot read registry response for ${name}`, {
          cause: error,
        });
      }
      await wait(10_000);
      continue;
    }
    if (response.status === 200) {
      assert.equal(doc?.name, name, `Wrong registry document for ${name}`);
      let complete = true;
      for (const [version, expected] of versions) {
        const id = `${name}@${version}`;
        const entry = doc.versions?.[version];
        if (!entry && attempt < attempts) {
          complete = false;
          continue;
        }
        assert(
          entry?.name === name && entry.version === version,
          `Missing or wrong registry version for ${id}`
        );
        assert.equal(
          entry.dist?.integrity,
          expected.integrity,
          `Registry hash mismatch for ${id}`
        );
        if (!doc.time?.[version]) complete = false;
      }
      if (complete || attempt >= attempts) return doc;
    } else {
      try {
        await response.body?.cancel();
      } catch {
        // A broken response stream can reject cancellation. The HTTP status
        // still determines whether to retry the read.
      }
      if (
        attempt >= attempts ||
        ![404, 429, 500, 502, 503, 504].includes(response.status)
      ) {
        throw new Error(`Registry HTTP ${response.status} for ${name}`);
      }
    }
    await wait(10_000);
  }
}

async function checkBytes(fetchImpl, name, version, dist, expected) {
  const id = `${name}@${version}`;
  const filename = `${name.split('/').at(-1)}-${version}.tgz`;
  const url = `${registry}/${name}/-/${filename}`;
  assert.equal(dist.tarball, url, `Unexpected tarball URL for ${id}`);
  const response = await get(fetchImpl, url, {
    signal: AbortSignal.timeout(120_000),
  });
  assert(
    response.status === 200 && response.body,
    `Tarball HTTP ${response.status} for ${id}`
  );
  const hash = createHash('sha512');
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    assert(size <= expected.size, `Tarball too large for ${id}`);
    hash.update(chunk);
  }
  assert.equal(size, expected.size, `Wrong tarball size for ${id}`);
  assert.equal(
    `sha512-${hash.digest('base64')}`,
    expected.integrity,
    `Tarball hash mismatch for ${id}`
  );
}

export async function verifyNpmTarballs(
  { packages },
  {
    fetchImpl = fetch,
    download = false,
    receipt,
    attempts = 1,
    wait = delay,
  } = {}
) {
  const records = [];
  // Fetch each package history once. Keep one history in memory at a time.
  for (const [name, versions] of groupPackages(packages, receipt)) {
    const doc = await registryDocument(
      fetchImpl,
      name,
      versions,
      attempts,
      wait
    );
    for (const [version, expected] of versions) {
      const id = `${name}@${version}`;
      const entry = doc.versions[version];
      const publishedAt = doc.time?.[version];
      validatePublicationTime(publishedAt, id);
      assert.equal(
        entry._npmUser?.trustedPublisher?.id,
        'github',
        `Missing GitHub publisher for ${id}`
      );
      if (download) {
        await checkBytes(fetchImpl, name, version, entry.dist, expected);
      }

      // Keep the private release plan and identities out of the report.
      records.push({
        name,
        version,
        integrity: expected.integrity,
        source: 'release-manifest',
        publishedAt,
      });
    }
  }
  return records;
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      download: { type: 'boolean' },
      receipt: { type: 'string' },
    },
    allowPositionals: true,
  });
  assert.equal(
    positionals.length,
    1,
    'Usage: node utils/npm-release-integrity.mjs [--download] [--receipt <file>] <npm/manifest.json>'
  );
  const manifest = JSON.parse(await readFile(positionals[0], 'utf8'));
  const records = await verifyNpmTarballs(manifest, {
    download: values.download,
    receipt:
      values.receipt === undefined
        ? undefined
        : await readFile(values.receipt, 'utf8'),
    attempts: 6,
  });
  console.log(JSON.stringify(records, null, 2));
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
