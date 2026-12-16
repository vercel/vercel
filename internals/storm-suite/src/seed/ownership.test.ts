import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

// This repository owns the factory layer (`src/seed/`, see "Factory layer" in
// the README), but storm still exports its own copy from
// `#storm/testserver-sdk`. This test keeps code here on the local copy. It
// goes away when storm stops exporting the seeder and the factories.

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const THIS_FILE = fileURLToPath(import.meta.url);

/** Where each name storm still exports is owned in this package. */
const LOCAL_HOME: Readonly<Record<string, string>> = {
  seeder: 'src/seed/seeder.ts',
  Seeder: 'src/seed/seeder.ts',
  Login: 'src/seed/seeder.ts',
  LoginOptions: 'src/seed/seeder.ts',
  LoginTeamOptions: 'src/seed/seeder.ts',
  SeedTeamMember: 'src/seed/seeder.ts',
  TeamRole: 'src/seed/seeder.ts',
  factories: 'src/seed/factories.ts',
  defineFactory: 'src/seed/definition.ts',
};

/** Where `name` lives here, or `undefined` when storm owns it. */
function localHome(name: string): string | undefined {
  if (Object.hasOwn(LOCAL_HOME, name)) return LOCAL_HOME[name];
  return /^Seeded\w*$/.test(name) ? 'src/seed/seeder.ts' : undefined;
}

/** The package's `.ts` and `.mts` files: under `src/` and `test/`, and at its root. */
function sourceFiles(): string[] {
  const files: string[] = [];
  const isSource = (name: string) => /\.m?ts$/.test(name);
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(path);
      } else if (isSource(entry.name)) {
        files.push(path);
      }
    }
  };
  walk(join(PACKAGE_ROOT, 'src'));
  walk(join(PACKAGE_ROOT, 'test'));
  for (const entry of readdirSync(PACKAGE_ROOT, { withFileTypes: true })) {
    if (entry.isFile() && isSource(entry.name)) {
      files.push(join(PACKAGE_ROOT, entry.name));
    }
  }
  return files.filter(file => file !== THIS_FILE).sort();
}

/** The problems in `text`, one line each. */
function ownershipProblems(text: string): string[] {
  const problems: string[] = [];
  const statement =
    /(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]#storm\/testserver-sdk['"]/g;
  for (const match of text.matchAll(statement)) {
    for (const specifier of (match[1] ?? '').split(',')) {
      const name = specifier
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)[0]
        ?.trim();
      if (name === undefined || name === '') continue;
      const home = localHome(name);
      if (home !== undefined) {
        problems.push(
          `imports ${name} from #storm/testserver-sdk; import it from ${home}, which this repository owns`
        );
      }
    }
  }
  if (/\bcontainer\.build\(/.test(text)) {
    problems.push(
      'calls container.build(; use the factories fixture, or createFactories from src/seed/factories.ts'
    );
  }
  return problems;
}

describe('the factory layer', () => {
  test('is imported from this package, not from storm', () => {
    const problems = sourceFiles().flatMap(file =>
      ownershipProblems(readFileSync(file, 'utf8')).map(
        problem => `${relative(PACKAGE_ROOT, file)}: ${problem}`
      )
    );
    expect(problems).toEqual([]);
  });

  test('catches storm imports of the seeder, the factories and seed types, and container.build calls', () => {
    expect(
      ownershipProblems(
        [
          "import { factories } from '#storm/testserver-sdk';",
          'import type {',
          '  Container,',
          '  SeededTeam,',
          '  Seeder as S,',
          "} from '#storm/testserver-sdk';",
          "export type { Login } from '#storm/testserver-sdk';",
          "import { type TeamRole, TestserverCallError } from '#storm/testserver-sdk';",
          'await container.build(factories.users, {});',
        ].join('\n')
      )
    ).toEqual([
      'imports factories from #storm/testserver-sdk; import it from src/seed/factories.ts, which this repository owns',
      'imports SeededTeam from #storm/testserver-sdk; import it from src/seed/seeder.ts, which this repository owns',
      'imports Seeder from #storm/testserver-sdk; import it from src/seed/seeder.ts, which this repository owns',
      'imports Login from #storm/testserver-sdk; import it from src/seed/seeder.ts, which this repository owns',
      'imports TeamRole from #storm/testserver-sdk; import it from src/seed/seeder.ts, which this repository owns',
      'calls container.build(; use the factories fixture, or createFactories from src/seed/factories.ts',
    ]);
    expect(
      ownershipProblems(
        "import type { Container, ProxyRequestRecord } from '#storm/testserver-sdk';\nawait container.buildUntyped('users', {});"
      )
    ).toEqual([]);
  });
});
