<p align="center">
  <a href="https://vercel.com">
    <img src="https://assets.vercel.com/image/upload/v1588805858/repositories/vercel/logo.png" height="96">
    <h3 align="center">Vercel</h3>
  </a>
  <p align="center">Develop. Preview. Ship.</p>
</p>

[Join the Vercel Community](https://community.vercel.com/)

## Usage

Vercel's frontend cloud gives developers frameworks, workflows, and infrastructure to build a faster, more personalized web.

On macOS and Linux (x64 or arm64), use the standalone installer to install Vercel CLI or switch from a package manager. The installer needs Bash, curl, and tar. It downloads the latest release independently of your package manager and its minimum release age.

```bash
curl -fsSL https://vercel.com/setup.sh | bash
```

Open a new terminal. Check the version and confirm that `installationType` is `"installer"`.

```bash
vercel --version
vercel upgrade --dry-run --json
```

If you use `vc`, check `vc upgrade --dry-run --json` too. If your shell still runs another copy, use `vercel doctor` to find the installations on `PATH`. Put the standalone installer's `bin` directory first. Run `vercel upgrade` for future updates.

On Windows or if you prefer npm, use `npm i -g vercel@latest` with Node.js 22 or later.

To quickly start a new project, run the following commands:

```bash
vercel init     # Pick an example project
cd <PROJECT>    # Change directory to the new project
vercel deploy   # Deploy to the cloud
```

Finally, [connect your Git repository to Vercel](https://vercel.com/docs/git) and deploy with `git push`.

## Documentation

Read the [CLI release notes](https://vercel.com/docs/cli/release-notes) or open `CHANGELOG.md` in the npm package.

For details on how to use Vercel CLI, check out our [documentation](https://vercel.com/docs/cli).

To manage schedules in a running development session, see [local schedules](docs/local-schedules.md).

For how `vercel` picks the runtime for each platform, see [launcher](docs/launcher.md).

## Help Pages for Programs

A program that installs `vercel` can read every command's help page without running the CLI once per command:

```js
import help from 'vercel/help.json' with { type: 'json' };
```

`help.commands` lists each command that `vercel help` lists, and each of its subcommands that isn't hidden, as `{ path, summary, help }`. `help` is the page that `vercel <path> --help` prints, as plain text at 80 columns, or `null` for a command that another program runs, such as `vercel sandbox`.

`help.json` is a snapshot taken when the package was built. It lists the commands of that build's default configuration, so it can differ from what `vercel help search` finds at runtime. For example, `vercel help search` finds `guidance status` with `FF_GUIDANCE_MODE=1`, but `help.json` doesn't list it.

## Telemetry

Vercel CLI collects telemetry about how the CLI is used. We use it to find bugs and decide what to work on next.

The CLI records:

- The command and subcommand you ran, and the names of the options and flags you passed. The values you pass are left out or replaced with `[REDACTED]`, except for a few fixed choices such as the target environment.
- Whether the command succeeded, how long it took, and, if it failed, the error code and the error message returned by the Vercel API.
- Your team and user IDs when you're logged in, and the IDs of the projects and deployments the command works with.
- A random device ID that is created on the first run and stored in the CLI's global config folder. It is sent on every run, including before you log in.
- Your CLI version, operating system, CPU architecture, CI provider, how the CLI was installed, and the name of the AI agent that ran the command, if any. The agent name can include its version.

To turn telemetry off, run:

```bash
vercel telemetry disable
```

You can also set the `VERCEL_TELEMETRY_DISABLED=1` environment variable. To check whether telemetry is on, run `vercel telemetry status`.

To learn more, see [Vercel CLI telemetry](https://vercel.com/docs/cli/about-telemetry).

## Local Development

To develop Vercel CLI, first check out the source code, install dependencies, and build all packages:

```bash
git clone https://github.com/vercel/vercel.git
cd vercel
pnpm install
pnpm build
```

At this point you can make modifications to the CLI source code and test them out locally. The CLI source code is located in the `internals/cli-core` directory. This package (`packages/cli`) only holds the `vercel` launcher, which runs the native binary or the JS CLI from [`@vercel/cli-support`](../cli-support), both built from that source.

```bash
cd internals/cli-core
```

Before you add or rename a command, flag, or output, read [AGENTS.md](../../internals/cli-core/AGENTS.md) and the CLI design system in [`.agents/skills/cli-ux`](../../internals/cli-core/.agents/skills/cli-ux/SKILL.md).

### `pnpm vercel <cli-commands...>`

From within the `internals/cli-core` directory, you can use the "vercel" script to quickly execute Vercel CLI from its TypeScript source code directly (without having to manually compile first). For example:

```bash
pnpm vercel deploy
pnpm vercel whoami
pnpm vercel login
pnpm vercel switch --debug
```

When you are satisfied with your changes, make a commit and create a pull request!

## Publishing

### Production Releases

Production releases are automated via the [`release.yml`](../../.github/workflows/release.yml) workflow, which runs on every push to `main`. It uses [changesets](https://github.com/changesets/changesets) to determine which packages need new versions. If there are pending changesets, the workflow either creates a "Version Packages" PR or publishes to npm with the `latest` dist-tag.

To include your changes in a release, add a changeset before merging your PR:

```bash
pnpm changeset
```

### Full Testing

`pnpm vercel` executes a locally built dist. Because this dist lives locally in this monorepo,
the existence of node_modules can sometimes affect the behavior of how `vercel` CLI picking
up dependencies. To test the full user experience of downloading the CLI from the npm registry:

```bash
# build the dist
monorepo_dir=$(pwd)
turbo build --filter=vercel
# use pnpm pack to create the same tarballs that are uploaded to the npm
# registry: vercel and the JS CLI
cli_support=$(cd packages/cli-support && pnpm pack)
dist=$(cd packages/cli && pnpm pack)

# In your test project
cd ~/dev/test-nextjs-proj

# The vercel bin always runs the published native binary for its version on
# macOS, Linux and Windows.
npm install --no-save $monorepo_dir/packages/cli/$dist
# To test your local changes, run the JS CLI directly. npm installs
# @vercel/cli-support only on operating systems without a native binary, so
# --force installs it on yours.
npm install --no-save --force $monorepo_dir/packages/cli-support/$cli_support
node node_modules/@vercel/cli-support/dist/vc.js build
```
