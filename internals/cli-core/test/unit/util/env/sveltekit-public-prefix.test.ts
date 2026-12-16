import { describe, expect, it } from 'vitest';
import fs from 'fs-extra';
import path from 'node:path';
import {
  parseSvelteKitPublicEnvVarPrefix,
  readLocalSvelteKitPublicPrefixes,
} from '../../../../src/util/env/sveltekit-public-prefix';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';

const BACKSLASH = String.fromCharCode(92);
const PLACEHOLDER = '$' + '{name}';
const CR = String.fromCharCode(13);
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const BOM = String.fromCharCode(0xfeff);

describe('parseSvelteKitPublicEnvVarPrefix', () => {
  it.each([
    [
      'a single-quoted string',
      "export default { kit: { env: { publicPrefix: 'BROWSER_' } } };",
      'BROWSER_',
    ],
    [
      'a double-quoted string',
      'export default { kit: { env: { publicPrefix: "CLIENT_" } } };',
      'CLIENT_',
    ],
    [
      'a template without a placeholder',
      'export default { kit: { env: { publicPrefix: `WEB_` } } };',
      'WEB_',
    ],
    [
      'an empty string',
      "export default { kit: { env: { publicPrefix: '' } } };",
      '',
    ],
    [
      'a quoted key',
      'export default { kit: { env: { "publicPrefix": "BROWSER_" } } };',
      'BROWSER_',
    ],
    [
      'a declared config object',
      `import adapter from '@sveltejs/adapter-auto';

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  kit: {
    adapter: adapter(),
    alias: { $lib: 'src/lib' },
    moduleExtensions: ['.js', '.ts'],
    env: { dir: '.', publicPrefix: 'BROWSER_' },
  },
};

export default config;
`,
      'BROWSER_',
    ],
    [
      'a TypeScript annotation',
      "import type { Config } from '@sveltejs/kit';\nconst config: Config = { kit: { env: { publicPrefix: 'BROWSER_' } } };\nexport default config;",
      'BROWSER_',
    ],
    [
      'a TypeScript satisfies clause',
      "export default { kit: { env: { publicPrefix: 'BROWSER_' as const } } } satisfies Config;",
      'BROWSER_',
    ],
    [
      'a config without semicolons',
      "const config = {\n  kit: { env: { publicPrefix: 'BROWSER_' } }\n}\nexport default config\n",
      'BROWSER_',
    ],
    [
      'values that the reader must skip',
      `export default {
  onwarn: (warning, handler) => { if (warning.code !== 'a11y') handler(warning); },
  extensions: ['.svelte', ...extra],
  kit: {
    version: { name: \`build-${PLACEHOLDER}\` },
    paths: { base: dev ? '' : '/docs' },
    prerender: { handleHttpError: ({ path }) => { if (/^\\/(api|img)\\//.test(path)) return; } },
    env: { publicPrefix: 'BROWSER_' },
  },
};`,
      'BROWSER_',
    ],
    [
      'the same name inside the config object',
      "const config = { kit: { typescript: { config: config => config }, env: { publicPrefix: 'BROWSER_' } } };\nexport default config;",
      'BROWSER_',
    ],
    [
      'a stale prefix in a line comment',
      "// publicPrefix: 'COMMENTED_'\nexport default { kit: { env: { publicPrefix: 'BROWSER_' } } };",
      'BROWSER_',
    ],
    [
      'a stale prefix in a block comment',
      "export default { kit: { env: { /* publicPrefix: 'COMMENTED_', */ publicPrefix: 'BROWSER_' } } };",
      'BROWSER_',
    ],
    [
      'a different object that is not exported',
      "const old = { kit: { env: { publicPrefix: 'OLD_' } } };\nconst config = { kit: { env: { publicPrefix: 'NEW_' } } };\nexport default config;",
      'NEW_',
    ],
    [
      'a config that calls a member with the name of the variable',
      "import * as dotenv from 'dotenv';\ndotenv.config();\nconst config = { kit: { adapter: adapter(), env: { publicPrefix: 'BROWSER_' } } };\nexport default config;",
      'BROWSER_',
    ],
    [
      'a config that imports a specifier with the name of the variable',
      "import { config as loadEnv } from 'dotenv';\nloadEnv();\nconst config = { kit: { env: { publicPrefix: 'BROWSER_' } } };\nexport default config;",
      'BROWSER_',
    ],
    [
      'a different object that has a key with the name of the variable',
      "const options = { config: true };\nconst config = { kit: { env: { publicPrefix: 'BROWSER_' } } };\nexport default config;",
      'BROWSER_',
    ],
    [
      'an object in parentheses after a JSDoc type',
      "export default /** @type {import('@sveltejs/kit').Config} */ ({ kit: { env: ({ publicPrefix: 'BROWSER_' }) } });",
      'BROWSER_',
    ],
    [
      'a declared object in parentheses',
      "const config = /** @type {import('@sveltejs/kit').Config} */ ({ kit: { env: { publicPrefix: 'BROWSER_' } } });\nexport default config;",
      'BROWSER_',
    ],
    [
      'a file with Windows line ends and a byte order mark',
      `${BOM}// config${CR}\nconst config = {${CR}\n  kit: { env: { publicPrefix: 'BROWSER_' } }${CR}\n}${CR}\nexport default config${CR}\n`,
      'BROWSER_',
    ],
    [
      'a file that starts with a hashbang',
      "#!/usr/bin/env node\nexport default { kit: { env: { publicPrefix: 'BROWSER_' } } };",
      'BROWSER_',
    ],
    [
      'a hashbang that looks like the start of a comment',
      "#!/*\nexport default { kit: { env: { publicPrefix: 'REAL_' } } };\n// */ export default {};",
      'REAL_',
    ],
    [
      'a line comment that a carriage return ends',
      `export default { kit: { env: { // note${CR}publicPrefix: 'BROWSER_' } } };`,
      'BROWSER_',
    ],
    [
      'a line comment that a line separator ends',
      `export default { kit: { env: { // note${LINE_SEPARATOR}publicPrefix: 'BROWSER_' } } };`,
      'BROWSER_',
    ],
  ])('reads the prefix from %s', (_name, config, prefix) => {
    expect(parseSvelteKitPublicEnvVarPrefix(config)).toEqual({
      status: 'ready',
      prefix,
    });
  });

  it.each([
    ['an empty config', 'export default {};'],
    [
      'the default template',
      'const config = { preprocess: vitePreprocess(), kit: { adapter: adapter() } };\nexport default config;',
    ],
    [
      'an env object without a prefix',
      "export default { kit: { env: { dir: '.' } } };",
    ],
    [
      'a prefix that is only in a line comment',
      "// publicPrefix: 'COMMENTED_'\nexport default { kit: { adapter: adapter() } };",
    ],
    [
      'a prefix that is only in a block comment',
      "export default { kit: { /* env: { publicPrefix: 'COMMENTED_' } */ adapter: adapter() } };",
    ],
    [
      'a prefix that is only in a string',
      'export default { kit: { appDir: "publicPrefix: \'BROWSER_\'" } };',
    ],
    [
      'a prefix in an object that is not kit.env',
      "export default { vitePlugin: { publicPrefix: 'OTHER_' }, kit: { files: { publicPrefix: 'OTHER_' } } };",
    ],
  ])('uses the SvelteKit default for %s', (_name, config) => {
    expect(parseSvelteKitPublicEnvVarPrefix(config)).toEqual({
      status: 'ready',
      prefix: null,
    });
  });

  it.each([
    [
      'a variable',
      'export default { kit: { env: { publicPrefix: prefix } } };',
    ],
    [
      'a shorthand property',
      'export default { kit: { env: { publicPrefix } } };',
    ],
    [
      'a concatenation',
      "export default { kit: { env: { publicPrefix: 'BROWSER_' + name } } };",
    ],
    [
      'a template with a placeholder',
      `export default { kit: { env: { publicPrefix: \`BROWSER_${PLACEHOLDER}\` } } };`,
    ],
    [
      'a string with an escape',
      `export default { kit: { env: { publicPrefix: 'BROWSER${BACKSLASH}x5f' } } };`,
    ],
    [
      'a conditional',
      "export default { kit: { env: { publicPrefix: dev ? 'DEV_' : 'BROWSER_' } } };",
    ],
    [
      'a call',
      "export default { kit: { env: { publicPrefix: getPrefix('BROWSER_') } } };",
    ],
    [
      'a getter',
      "export default { kit: { env: { get publicPrefix() { return 'BROWSER_'; } } } };",
    ],
    [
      'a quoted getter',
      "export default { kit: { env: { get 'publicPrefix'() { return 'BROWSER_'; } } } };",
    ],
    [
      'a method',
      "export default { kit: { env: { publicPrefix() { return 'BROWSER_'; } } } };",
    ],
    [
      'a key with a Unicode escape',
      `export default { kit: { env: { publicPrefi${BACKSLASH}u0078: 'BROWSER_' } } };`,
    ],
    [
      'two prefix keys',
      "export default { kit: { env: { publicPrefix: 'BROWSER_', 'publicPrefix': 'CLIENT_' } } };",
    ],
    [
      'a spread after the prefix',
      "export default { kit: { env: { publicPrefix: 'BROWSER_', ...sharedEnv } } };",
    ],
    [
      'a spread before the prefix',
      "export default { kit: { env: { ...sharedEnv, publicPrefix: 'BROWSER_' } } };",
    ],
    [
      'a computed key',
      "export default { kit: { env: { publicPrefix: 'BROWSER_', [key]: value } } };",
    ],
    [
      'a spread env object',
      'export default { kit: { env: { ...sharedEnv } } };',
    ],
    ['a spread kit object', 'export default { kit: { ...sharedKit } };'],
    ['a spread config object', 'export default { ...shared };'],
    [
      'an env object from a variable',
      'export default { kit: { adapter: adapter(), env: sharedEnv } };',
    ],
    ['a shorthand env object', 'export default { kit: { env } };'],
    ['a kit object from a variable', 'export default { kit: shared };'],
    ['a kit object from a call', 'export default { kit: makeKit() };'],
    [
      'a wrapped config',
      "export default defineConfig({ kit: { env: { publicPrefix: 'BROWSER_' } } });",
    ],
    [
      'a config from a call',
      'const config = makeConfig();\nexport default config;',
    ],
    [
      'an imported config',
      "import config from './base.js';\nexport default config;",
    ],
    [
      'a config that a later statement changes',
      "const config = { kit: { env: { publicPrefix: 'BROWSER_' } } };\nconfig.kit.env.publicPrefix = 'CLIENT_';\nexport default config;",
    ],
    [
      'a config that a function changes',
      "const config = { kit: {} };\nfunction setEnv() { config.kit.env = { publicPrefix: 'CLIENT_' }; }\nsetEnv();\nexport default config;",
    ],
    [
      'a config that is assigned again',
      "let config = { kit: {} };\nconfig = { kit: { env: { publicPrefix: 'CLIENT_' } } };\nexport default config;",
    ],
    [
      'a named export as default',
      "const config = { kit: { env: { publicPrefix: 'BROWSER_' } } };\nexport { config as default };",
    ],
    [
      'a CommonJS export',
      "module.exports = { kit: { env: { publicPrefix: 'BROWSER_' } } };",
    ],
    [
      'no export',
      "const old = { kit: { env: { publicPrefix: 'OLD_' } } };\nconst config = { kit: { env: { publicPrefix: 'NEW_' } } };",
    ],
    [
      'an exported object that an expression continues',
      "export default { kit: { env: { publicPrefix: 'BROWSER_' } } }.wrapped;",
    ],
    [
      'a bracket that does not close',
      "export default { kit: { env: { publicPrefix: 'BROWSER_' } };",
    ],
    [
      'a string that does not close',
      "export default { kit: { appDir: 'app } };",
    ],
    ['a comment that does not close', 'export default { kit: {} }; /* open'],
    [
      'a prototype that has the kit object',
      "export default { __proto__: { kit: { env: { publicPrefix: 'BROWSER_' } } } };",
    ],
    [
      'a prototype that has the env object',
      "export default { kit: { __proto__: { env: { publicPrefix: 'BROWSER_' } } } };",
    ],
    [
      'a quoted prototype that has the prefix',
      "export default { kit: { env: { '__proto__': { publicPrefix: 'BROWSER_' } } } };",
    ],
    [
      'a division after a member with the name of a keyword',
      "const config = { kit: {} };\nconst iterator = { return: 4 };\niterator.return / (config.kit.env = { publicPrefix: 'BROWSER_' }) / 2;\nexport default config;",
    ],
    [
      'a division after a variable with the name of',
      "const config = { kit: {} };\nconst of = 4;\nof / (config.kit.env = { publicPrefix: 'BROWSER_' }) / 2;\nexport default config;",
    ],
    [
      'a slash after a parenthesis',
      "if (0) /`/.test('');\nexport default { kit: { env: { publicPrefix: 'REAL_' } } };\n// ` ; export default {};",
    ],
    [
      'a slash after a block',
      "function f() {}\n/`/.test('');\nexport default { kit: { env: { publicPrefix: 'REAL_' } } };\n// ` ; export default {};",
    ],
    [
      'a config that a template placeholder changes',
      `const config = { kit: {} };\nconsole.error(\`\${Object.assign(config.kit, { env: { publicPrefix: 'BROWSER_' } })}\`.length);\nexport default config;`,
    ],
    [
      'a variable with the name async before an exported function',
      "const async = { kit: { env: { publicPrefix: 'FAKE_' } } };\nexport default async function () {}",
    ],
    [
      'an exported value that an operator continues on the same line',
      "const config = { kit: {} };\nconst other = { kit: { env: { publicPrefix: 'BROWSER_' } } };\nexport default config && other;",
    ],
    [
      'a template with a carriage return',
      `export default { kit: { env: { publicPrefix: \`A${CR}\nB\` } } };`,
    ],
    [
      'a string with a line break',
      "export default { kit: { env: { publicPrefix: 'BROWSER_\n' } } };",
    ],
    ['an empty file', ''],
  ])('does not guess the prefix from %s', (_name, config) => {
    expect(parseSvelteKitPublicEnvVarPrefix(config)).toEqual({
      status: 'unavailable',
    });
  });
});

describe('readLocalSvelteKitPublicPrefixes', () => {
  it('reports a project without svelte.config.js as missing', async () => {
    await expect(
      readLocalSvelteKitPublicPrefixes(setupTmpDir())
    ).resolves.toEqual({
      status: 'missing',
    });
  });

  it('reports a root directory that does not exist as missing', async () => {
    await expect(
      readLocalSvelteKitPublicPrefixes(setupTmpDir(), 'apps/web')
    ).resolves.toEqual({ status: 'missing' });
  });

  it('adds the Vite prefix to the configured prefix', async () => {
    const cwd = setupTmpDir();
    await fs.outputFile(
      path.join(cwd, 'apps/web/svelte.config.js'),
      "export default { kit: { env: { publicPrefix: 'BROWSER_' } } };"
    );
    await expect(
      readLocalSvelteKitPublicPrefixes(cwd, 'apps/web')
    ).resolves.toEqual({ status: 'ready', prefixes: ['BROWSER_', 'VITE_'] });
  });

  it('uses the SvelteKit default prefix when the config sets none', async () => {
    const cwd = setupTmpDir();
    await fs.writeFile(
      path.join(cwd, 'svelte.config.js'),
      'export default { kit: {} };'
    );
    await expect(readLocalSvelteKitPublicPrefixes(cwd)).resolves.toEqual({
      status: 'ready',
      prefixes: ['PUBLIC_', 'VITE_'],
    });
  });

  it('reports a prefix that it cannot read as unavailable', async () => {
    const cwd = setupTmpDir();
    await fs.writeFile(
      path.join(cwd, 'svelte.config.js'),
      'export default { kit: { env: { publicPrefix: prefix } } };'
    );
    await expect(readLocalSvelteKitPublicPrefixes(cwd)).resolves.toEqual({
      status: 'unavailable',
    });
  });

  it('reports a svelte.config.js that it cannot read as unavailable', async () => {
    const cwd = setupTmpDir();
    // A directory with the name of the file: the read fails, but not with "not found".
    await fs.mkdirp(path.join(cwd, 'svelte.config.js'));
    await expect(readLocalSvelteKitPublicPrefixes(cwd)).resolves.toEqual({
      status: 'unavailable',
    });
  });
});
