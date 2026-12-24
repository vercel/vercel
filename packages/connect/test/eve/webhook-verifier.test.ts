import { verifyVercelOidcToken } from '@vercel/oidc-verify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectDiscordCredentials,
  connectGitHubCredentials,
  connectLinearCredentials,
  connectLinqCredentials,
  connectResendCredentials,
  connectSendblueCredentials,
  connectSlackCredentials,
  connectTeamsCredentials,
  connectTelegramCredentials,
} from '../../src/eve/index.js';

vi.mock('@vercel/oidc', () => ({
  getVercelOidcToken: vi.fn(),
}));

vi.mock('@vercel/oidc-verify', () => ({
  verifyVercelOidcToken: vi.fn(),
}));

type Verifier = (request: Request, body: string) => unknown;

const helpers: Array<[string, string, () => { webhookVerifier?: unknown }]> = [
  ['Discord', 'discord/bot', () => connectDiscordCredentials('discord/bot')],
  ['GitHub', 'github/app', () => connectGitHubCredentials('github/app')],
  ['Linear', 'linear/app', () => connectLinearCredentials('linear/app')],
  ['Linq', 'linq/agent', () => connectLinqCredentials('linq/agent')],
  [
    'Microsoft Teams',
    'microsoft-teams/bot',
    () => connectTeamsCredentials('microsoft-teams/bot'),
  ],
  ['Resend', 'resend/agent', () => connectResendCredentials('resend/agent')],
  [
    'Sendblue',
    'sendblue/agent',
    () => connectSendblueCredentials('sendblue/agent'),
  ],
  ['Slack', 'slack/bot', () => connectSlackCredentials('slack/bot')],
  [
    'Telegram',
    'telegram/agent',
    () => connectTelegramCredentials('telegram/agent'),
  ],
];

function forwardedWebhook(): Request {
  return new Request('https://agent.example/webhook', {
    method: 'POST',
    headers: { authorization: 'Bearer forwarded_token' },
  });
}

function triggerClaim(uid: string, projectUid?: string) {
  return {
    id: 'scl_connector',
    uid,
    ...(projectUid ? { projectUid } : {}),
    type: 'channel',
    service: 'chat',
  };
}

function verified(connectorUid: string, projectUid?: string) {
  return {
    payload: {
      aud: 'https://vercel.com/acme',
      trigger: triggerClaim(connectorUid, projectUid),
    },
  } as unknown as Awaited<ReturnType<typeof verifyVercelOidcToken>>;
}

describe('Eve channel credential webhook verification', () => {
  beforeEach(() => {
    vi.mocked(verifyVercelOidcToken).mockReset();
  });

  it.each(
    helpers
  )('%s pins forwarded tokens to the deployment project, environment and connector', async (_name, connector, build) => {
    vi.mocked(verifyVercelOidcToken).mockResolvedValue(verified(connector));
    const verify = build().webhookVerifier as Verifier;

    await expect(verify(forwardedWebhook(), '{}')).resolves.toBe(true);
    // No options: verifyVercelOidcToken defaults to VERCEL_PROJECT_ID and
    // VERCEL_TARGET_ENV / VERCEL_ENV, so other environments are rejected.
    expect(verifyVercelOidcToken).toHaveBeenCalledWith(
      'forwarded_token',
      undefined
    );
  });

  it.each(
    helpers
  )('%s accepts a delivery matching signed trigger.projectUid', async (_name, connector, build) => {
    vi.mocked(verifyVercelOidcToken).mockResolvedValue(
      verified(`${connector}-team-uid`, connector)
    );
    const verify = build().webhookVerifier as Verifier;

    await expect(verify(forwardedWebhook(), '{}')).resolves.toBe(true);
  });

  it.each(
    helpers
  )('%s rejects a token re-minted by the audience exchange', async (_name, connector, build) => {
    vi.mocked(verifyVercelOidcToken).mockResolvedValue({
      payload: {
        aud: 'https://partner.example',
        act: { aud: 'https://vercel.com/acme' },
        trigger: triggerClaim(connector),
      },
    } as unknown as Awaited<ReturnType<typeof verifyVercelOidcToken>>);
    const verify = build().webhookVerifier as Verifier;

    await expect(verify(forwardedWebhook(), '{}')).rejects.toThrow(
      'Exchanged OIDC tokens are not accepted'
    );
  });

  it.each(
    helpers
  )('%s rejects a delivery signed for another connector', async (_name, connector, build) => {
    vi.mocked(verifyVercelOidcToken).mockResolvedValue(
      verified(`${connector}-other`)
    );
    const verify = build().webhookVerifier as Verifier;

    await expect(verify(forwardedWebhook(), '{}')).rejects.toThrow(
      'Connect trigger does not match the connector'
    );
  });
});
