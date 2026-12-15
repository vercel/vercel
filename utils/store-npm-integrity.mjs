import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  validatePackage,
  validatePublicationTime,
} from './npm-release-integrity.mjs';

export function validateReport(report) {
  assert(
    Array.isArray(report) && report.length > 0,
    'Expected npm integrity records'
  );
  const seen = new Set();
  return report.map(({ name, version, integrity, publishedAt, source }) => {
    validatePackage({ name, version, integrity });
    const id = `${name}@${version}`;
    validatePublicationTime(publishedAt, id);
    assert(
      source === 'release-manifest' || source === 'npm-registry',
      `Invalid source for ${id}`
    );
    assert(!seen.has(id), `Duplicate record for ${id}`);
    seen.add(id);
    return {
      package_name: name,
      version,
      integrity,
      published_at: publishedAt,
      source,
    };
  });
}

export async function storeReport(report, sql) {
  const rows = validateReport(report);
  if (sql) {
    // A conflicting hash makes integrity NULL. Its NOT NULL constraint aborts
    // the entire statement, including any new rows in the same import.
    await sql`
      INSERT INTO npm_release_integrity AS saved
        (package_name, version, integrity, published_at, source)
      SELECT package_name, version, integrity, published_at, source
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        AS incoming(package_name text, version text, integrity text,
                    published_at timestamptz, source text)
      ON CONFLICT (package_name, version) DO UPDATE SET
        integrity = CASE WHEN saved.integrity = EXCLUDED.integrity THEN saved.integrity END,
        source = CASE WHEN saved.source = 'release-manifest' THEN saved.source ELSE EXCLUDED.source END,
        published_at = CASE WHEN saved.source = 'release-manifest' THEN saved.published_at ELSE EXCLUDED.published_at END
    `;
  }
  return rows.length;
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { apply: { type: 'boolean' } },
    allowPositionals: true,
  });
  assert.equal(
    positionals.length,
    1,
    'Usage: node utils/store-npm-integrity.mjs [--apply] <report.json>'
  );
  const report = JSON.parse(await readFile(positionals[0], 'utf8'));
  let sql;
  if (values.apply) {
    const url = process.env.CLI_RELEASE_NOTES_DATABASE_URL;
    assert(url, 'Missing CLI_RELEASE_NOTES_DATABASE_URL');
    const { neon } = await import('@neondatabase/serverless');
    sql = neon(url);
  }
  const count = await storeReport(report, sql);
  console.log(
    `${sql ? 'Stored' : 'Validated'} ${count} npm integrity records.`
  );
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
