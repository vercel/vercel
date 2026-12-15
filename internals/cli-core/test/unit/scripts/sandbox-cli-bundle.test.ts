import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import semver from 'semver';
import { describe, expect, it } from 'vitest';

// The build bundles the Sandbox CLI (`sandbox`, a devDependency) into dist.
// esbuild follows its imports. It can't follow a package that bundled code
// loads at run time with `createRequire(import.meta.url)`. Each such package
// must be a dependency of the CLI: then the JS CLI installs it and the native
// binary stages it.
const sandboxRoot = dirname(
  createRequire(__filename).resolve('sandbox/package.json')
);
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const core = readJson(join(__dirname, '..', '..', '..', 'package.json'));

/** The JavaScript files below `dir`, without nested `node_modules`. */
function scripts(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : scripts(path);
    }
    return /\.[cm]?js$/.test(entry.name) ? [path] : [];
  });
}

/** Where `name` is installed for the package at `from`, as Node.js finds it. */
function installed(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const path = join(dir, 'node_modules', name);
    if (existsSync(join(path, 'package.json'))) return realpathSync(path);
    if (dir === dirname(dir)) return undefined;
  }
}

/** The package at `root` and each package that it depends on, by directory. */
function closure(root: string): Map<string, { name: string }> {
  const packages = new Map<string, { name: string }>();
  const queue = [realpathSync(root)];
  for (let dir = queue.pop(); dir; dir = queue.pop()) {
    if (packages.has(dir)) continue;
    const manifest = readJson(join(dir, 'package.json'));
    packages.set(dir, manifest);
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      const path = installed(name, dir);
      if (path) queue.push(path);
    }
  }
  return packages;
}

const IDENTIFIER = '[A-Za-z_$][\\w$]*';
const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `a as b` pairs of an import or export list, as `[a, b]`. */
function bindings(list = ''): [string, string][] {
  return list.split(',').map(item => {
    const [name, alias = name] = item.trim().split(' as ');
    return [name, alias];
  });
}

/**
 * What the files load with the `require` of a `createRequire` helper: a file
 * with `import{createRequire as e}from"node:module"`, `m=e(import.meta.url)`
 * and `export{m as i}`, and the files that import `i` from it.
 */
function runTimeRequires(files: string[]): string[] {
  const found = new Set<string>();
  const source = (file: string) => readFileSync(file, 'utf8');
  for (const helper of files) {
    const code = source(helper);
    const createRequireName = bindings(
      code.match(/import\{([^}]*)\}from["']node:module["']/)?.[1]
    ).find(([name]) => name === 'createRequire')?.[1];
    const local =
      createRequireName &&
      code.match(
        new RegExp(
          `(${IDENTIFIER})=${escapeRegExp(createRequireName)}\\(import\\.meta\\.url\\)`
        )
      )?.[1];
    if (!local) continue;
    const exported = bindings(code.match(/export\{([^}]*)\}/)?.[1]).find(
      ([name]) => name === local
    )?.[1];
    const helperName = escapeRegExp(basename(helper));
    for (const file of files) {
      const text = source(file);
      const name =
        file === helper
          ? local
          : exported &&
            bindings(
              text.match(
                new RegExp(`import\\{([^}]*)\\}from["']\\./${helperName}["']`)
              )?.[1]
            ).find(([imported]) => imported === exported)?.[1];
      if (!name) continue;
      const calls = new RegExp(
        `(?<![\\w$.])${escapeRegExp(name)}\\((["'\`])([^"'\`]+)\\1\\)`,
        'g'
      );
      for (const [, , specifier] of text.matchAll(calls)) {
        found.add(specifier);
      }
    }
  }
  return [...found];
}

describe('the bundled Sandbox CLI', () => {
  const sandbox = readJson(join(sandboxRoot, 'package.json'));
  const requires = runTimeRequires(scripts(sandboxRoot));
  const isBuiltin = (specifier: string) =>
    builtinModules.includes(specifier.replace(/^node:/, ''));

  it('loads Node.js modules at run time, which shows that the scan works', () => {
    expect(requires.filter(isBuiltin)).not.toEqual([]);
  });

  it('loads at run time only packages that the CLI depends on', () => {
    // The scan does not know scopes, so it also finds strings that are not
    // modules. A package is a string that is installed for the Sandbox CLI.
    const packages = requires.filter(
      specifier => !isBuiltin(specifier) && installed(specifier, sandboxRoot)
    );
    for (const name of packages) {
      expect(Object.keys(core.dependencies)).toContain(name);
      expect(
        semver.satisfies(core.dependencies[name], sandbox.dependencies[name])
      ).toBe(true);
    }
  });

  it('is the only package of its dependency tree that makes its own require', () => {
    // A second package with `createRequire` needs the same check as above.
    const withCreateRequire = [...closure(sandboxRoot)]
      .filter(([dir]) =>
        scripts(dir).some(file =>
          readFileSync(file, 'utf8').includes('createRequire')
        )
      )
      .map(([, manifest]) => manifest.name);
    expect(withCreateRequire).toEqual(['sandbox']);
  });
});
