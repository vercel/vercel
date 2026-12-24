import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CODING_AGENTS,
  CLAUDE_DESKTOP_SESSIONS_LABEL,
  CODEX_SESSIONS_LABEL,
  CODING_AGENT_DOCS_URL,
  buildSetupPlan,
  KEY_PLACEHOLDER,
} from '../src';

let home: string;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'agent-setup-agents-'));
  vi.stubEnv('SHELL', '/bin/zsh');
  vi.stubEnv('ZDOTDIR', '');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

describe('agent metadata', () => {
  it('links every agent to its own page in the AI Gateway docs', () => {
    // No page for Claude Desktop yet: it links the coding agents' index.
    const withPages = CODING_AGENTS.filter(
      agent => agent.id !== 'claude-desktop'
    );
    expect(
      CODING_AGENTS.find(agent => agent.id === 'claude-desktop')?.docsUrl
    ).toBe(CODING_AGENT_DOCS_URL);
    const slugs = withPages.map(agent => {
      expect(agent.docsUrl.startsWith(`${CODING_AGENT_DOCS_URL}/`)).toBe(true);
      return agent.docsUrl.slice(CODING_AGENT_DOCS_URL.length + 1);
    });
    expect(new Set(slugs).size).toBe(withPages.length);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9-]+$/);
  });

  it('marks only the agents whose setup ends inside the agent as manual', () => {
    expect(
      CODING_AGENTS.filter(agent => agent.manualSetup).map(agent => agent.id)
    ).toEqual(['claude-desktop', 'cursor']);
  });

  it('names the sessions each migration copies', () => {
    const labels = Object.fromEntries(
      CODING_AGENTS.filter(agent => agent.sessionMigration).map(agent => [
        agent.id,
        agent.sessionMigration?.label,
      ])
    );
    expect(labels).toEqual({
      'claude-code': CLAUDE_DESKTOP_SESSIONS_LABEL,
      codex: CODEX_SESSIONS_LABEL,
    });
  });
});

describe('every coding agent', () => {
  it('has a unique id', () => {
    const ids = CODING_AGENTS.map(a => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(
    CODING_AGENTS.map(a => [a.id, a] as const)
  )('%s plans a setup without errors, in both key modes', async (_id, agent) => {
    for (const useKeychain of [false, true]) {
      const plan = await buildSetupPlan([agent], {
        apiKey: KEY_PLACEHOLDER,
        home,
        useKeychain,
        topModels: [{ id: 'anthropic/claude-fable-5', name: 'Claude Fable 5' }],
        gatewayModels: [],
      });
      expect(plan.changes.filter(c => c.status === 'error')).toEqual([]);
      for (const change of plan.changes) {
        expect(change.kinds.length).toBeGreaterThan(0);
      }
    }
  });
});
