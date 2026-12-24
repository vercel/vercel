# @vercel/detect-agent

## 2.0.0

### Major Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

## 1.2.8

### Patch Changes

- 8123965: Detect GitHub Copilot CLI from `COPILOT_CLI` and `COPILOT_AGENT_SESSION_ID`, which Copilot CLI sets on the commands it runs, instead of `COPILOT_MODEL`, `COPILOT_ALLOW_ALL` and `COPILOT_GITHUB_TOKEN`. Those are settings people export in their shell profile (`vercel ai-gateway setup` writes `COPILOT_MODEL`), so a plain terminal was reported as Copilot and destructive commands stopped asking for confirmation.

## 1.2.7

### Patch Changes

- f7da501: Add fx and eve to detect-agent supported agents

## 1.2.6

### Patch Changes

- e35da01: Detect OpenCode CLI subprocesses using the `OPENCODE=1` environment marker, in addition to `OPENCODE_CLIENT`.

## 1.2.5

### Patch Changes

- 2da7809: Remove redundant and ineffective package tests.

## 1.2.4

### Patch Changes

- 6d7fbfa: Bump all workspace packages to trigger a full publish from vercel-internal.

## 1.2.3

### Patch Changes

- Add v0 to detect-agent supported agents ([#16016](https://github.com/vercel/vercel/pull/16016))

## 1.2.2

### Patch Changes

- Detect Cursor agent execution when `CURSOR_EXTENSION_HOST_ROLE=agent-exec` is set so tools launched from Cursor still report the `cursor-cli` agent when `CURSOR_AGENT` is not present. ([#15879](https://github.com/vercel/vercel/pull/15879))

## 1.2.1

### Patch Changes

- Add GitHub Copilot detection support by recognizing `AI_AGENT=github-copilot|github-copilot-cli` and fallback Copilot CLI environment variables (`COPILOT_MODEL`, `COPILOT_ALLOW_ALL`, and `COPILOT_GITHUB_TOKEN`). ([#15449](https://github.com/vercel/vercel/pull/15449))

## 1.2.0

### Minor Changes

- Add `cowork` as a distinct agent name to differentiate Claude Cowork from Claude Code via the `CLAUDE_CODE_IS_COWORK` environment variable. ([#15441](https://github.com/vercel/vercel/pull/15441))

## 1.1.1

### Patch Changes

- Add Antigravity agent detection via `ANTIGRAVITY_AGENT` environment variable ([#15413](https://github.com/vercel/vercel/pull/15413))

- Detect Codex when `CODEX_CI` or `CODEX_THREAD_ID` is present. ([#15412](https://github.com/vercel/vercel/pull/15412))

## 1.1.0

### Minor Changes

- Detect Augment and OpenCode agents ([#14635](https://github.com/vercel/vercel/pull/14635))

## 1.0.0

### Major Changes

- Change return format to be an object to future proof ([#13965](https://github.com/vercel/vercel/pull/13965))

## 0.2.0

### Minor Changes

- Improve agent detection ([#13762](https://github.com/vercel/vercel/pull/13762))

## 0.1.0

### Minor Changes

- Initial release ([#13745](https://github.com/vercel/vercel/pull/13745))
