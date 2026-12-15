import { verifyVercelOidcToken } from '@vercel/oidc-verify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectDiscordAdapter,
  connectGitHubAdapter,
  connectLinearAdapter,
  connectLinqAdapter,
  connectResendAdapter,
  connectSendblueAdapter,
  connectSlackAdapter,
  connectTeamsAdapter,
  createConnectWebhookVerifier,
} from '../../src/chat/index.js';

vi.mock('@vercel/oidc-verify', () => ({
  verifyVercelOidcToken: vi.fn(),
}));

function verified(
  payload: Record<string, unknown>
): Awaited<ReturnType<typeof verifyVercelOidcToken>> {
  return { payload } as Awaited<ReturnType<typeof verifyVercelOidcToken>>;
}

const triggerClaim = {
  id: 'scl_abc123',
  uid: 'slack/acme-slack',
  type: 'slack',
  service: 'slack',
};

const exchangedToken = {
  aud: 'https://partner.example',
  act: { aud: 'https://vercel.com/acme' },
  trigger: triggerClaim,
};

describe('createConnectWebhookVerifier', () => {
  beforeEach(() => {
    vi.mocked(verifyVercelOidcToken)
      .mockReset()
      .mockResolvedValue(
        verified({ aud: 'https://vercel.com/acme', trigger: triggerClaim })
      );
  });

  it('verifies a forwarded bearer token and returns true', async () => {
    const verifier = createConnectWebhookVerifier();
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer connect_oidc_token' },
    });

    await expect(verifier(request, '{}')).resolves.toBe(true);
    expect(verifyVercelOidcToken).toHaveBeenCalledWith(
      'connect_oidc_token',
      undefined
    );
  });

  it('accepts a raw byte body', async () => {
    const verifier = createConnectWebhookVerifier();
    const request = new Request('https://example.com/api/webhooks/linq', {
      headers: { authorization: 'Bearer connect_oidc_token' },
    });

    await expect(verifier(request, new Uint8Array([123, 125]))).resolves.toBe(
      true
    );
    expect(verifyVercelOidcToken).toHaveBeenCalledWith(
      'connect_oidc_token',
      undefined
    );
  });

  it('forwards verifier options to verifyVercelOidcToken', async () => {
    const options = { projectId: 'prj_123', environment: 'production' };
    const verifier = createConnectWebhookVerifier(options);
    const request = new Request('https://example.com/api/webhooks/github', {
      headers: { authorization: 'Bearer another_token' },
    });

    await verifier(request, '{}');
    expect(verifyVercelOidcToken).toHaveBeenCalledWith(
      'another_token',
      options
    );
  });

  it('trims surrounding whitespace from the token', async () => {
    const verifier = createConnectWebhookVerifier();
    const request = new Request('https://example.com/api/webhooks/linear', {
      headers: { authorization: 'Bearer   spaced_token   ' },
    });

    await verifier(request, '{}');
    expect(verifyVercelOidcToken).toHaveBeenCalledWith(
      'spaced_token',
      undefined
    );
  });

  it('accepts a case-insensitive bearer scheme', async () => {
    const verifier = createConnectWebhookVerifier();
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'bearer lower_case_token' },
    });

    await expect(verifier(request, '{}')).resolves.toBe(true);
    expect(verifyVercelOidcToken).toHaveBeenCalledWith(
      'lower_case_token',
      undefined
    );
  });

  it('throws when the Authorization header is missing', async () => {
    const verifier = createConnectWebhookVerifier();
    const request = new Request('https://example.com/api/webhooks/slack');

    await expect(verifier(request, '{}')).rejects.toThrow(
      'Missing Authorization bearer token'
    );
    expect(verifyVercelOidcToken).not.toHaveBeenCalled();
  });

  it('throws when the Authorization header is not a bearer token', async () => {
    const verifier = createConnectWebhookVerifier();
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Basic dXNlcjpwYXNz' },
    });

    await expect(verifier(request, '{}')).rejects.toThrow(
      'Missing Authorization bearer token'
    );
    expect(verifyVercelOidcToken).not.toHaveBeenCalled();
  });

  it('propagates verification failures', async () => {
    vi.mocked(verifyVercelOidcToken).mockRejectedValue(
      new Error('invalid token')
    );
    const verifier = createConnectWebhookVerifier();
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer bad_token' },
    });

    await expect(verifier(request, '{}')).rejects.toThrow('invalid token');
  });

  it('rejects a token re-minted by the audience exchange', async () => {
    vi.mocked(verifyVercelOidcToken).mockResolvedValue(
      verified(exchangedToken)
    );
    const verifier = createConnectWebhookVerifier();
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer exchanged_token' },
    });

    await expect(verifier(request, '{}')).rejects.toThrow(
      'Exchanged OIDC tokens are not accepted'
    );
  });

  it('rejects exchanged tokens even when an audience is configured', async () => {
    vi.mocked(verifyVercelOidcToken).mockResolvedValue(
      verified(exchangedToken)
    );
    const options = { audience: 'https://partner.example' };
    const verifier = createConnectWebhookVerifier(options);
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer partner_token' },
    });

    await expect(verifier(request, '{}')).rejects.toThrow(
      'Exchanged OIDC tokens are not accepted'
    );
    expect(verifyVercelOidcToken).toHaveBeenCalledWith(
      'partner_token',
      options
    );
  });

  it('accepts unexchanged tokens when an audience is configured', async () => {
    vi.mocked(verifyVercelOidcToken).mockResolvedValue(
      verified({ aud: 'https://partner.example', trigger: triggerClaim })
    );
    const options = { audience: 'https://partner.example' };
    const verifier = createConnectWebhookVerifier(options);
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer partner_token' },
    });

    await expect(verifier(request, '{}')).resolves.toBe(true);
  });

  it('rejects a token without a Connect trigger claim', async () => {
    vi.mocked(verifyVercelOidcToken).mockResolvedValue(
      verified({ aud: 'https://vercel.com/acme' })
    );
    const verifier = createConnectWebhookVerifier();
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer project_token' },
    });

    await expect(verifier(request, '{}')).rejects.toThrow(
      'Missing Connect trigger claim'
    );
  });

  it.each([
    ['a non-object trigger', 'slack/acme-slack'],
    ['a missing trigger id', { uid: 'slack/acme-slack' }],
    ['a missing trigger uid', { id: 'scl_abc123' }],
    ['an empty trigger id', { id: '', uid: 'slack/acme-slack' }],
    ['an empty trigger uid', { id: 'scl_abc123', uid: '' }],
    [
      'an empty trigger projectUid',
      { id: 'scl_abc123', uid: 'slack/acme-slack', projectUid: '' },
    ],
    [
      'a non-string trigger projectUid',
      { id: 'scl_abc123', uid: 'slack/acme-slack', projectUid: 123 },
    ],
  ])('rejects a malformed Connect trigger claim (%s)', async (_label, trigger) => {
    vi.mocked(verifyVercelOidcToken).mockResolvedValue(
      verified({
        aud: 'https://vercel.com/acme',
        trigger,
      })
    );
    const verifier = createConnectWebhookVerifier();
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer connect_oidc_token' },
    });

    await expect(verifier(request, '{}')).rejects.toThrow(
      'Missing Connect trigger claim'
    );
  });

  it.each([
    ['the canonical connector id', 'scl_abc123'],
    ['the connector uid', 'slack/acme-slack'],
  ])('accepts a delivery for %s', async (_label, connector) => {
    const verifier = createConnectWebhookVerifier({ connector });
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer connect_oidc_token' },
    });

    await expect(verifier(request, '{}')).resolves.toBe(true);
  });

  it('accepts a delivery matching signed trigger.projectUid', async () => {
    vi.mocked(verifyVercelOidcToken).mockResolvedValue(
      verified({
        aud: 'https://vercel.com/acme',
        trigger: { ...triggerClaim, projectUid: 'slack/bot' },
      })
    );
    const verifier = createConnectWebhookVerifier({ connector: 'slack/bot' });
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer connect_oidc_token' },
    });

    await expect(verifier(request, '{}')).resolves.toBe(true);
  });

  it.each([
    ['a different canonical connector id', 'scl_other999'],
    ['a different connector uid', 'slack/other-slack'],
    ['an empty connector string', ''],
  ])('rejects a delivery for %s', async (_label, connector) => {
    vi.mocked(verifyVercelOidcToken).mockResolvedValue(
      verified({
        aud: 'https://vercel.com/acme',
        trigger: { ...triggerClaim, projectUid: 'slack/bot' },
      })
    );
    const verifier = createConnectWebhookVerifier({ connector });
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer connect_oidc_token' },
    });

    await expect(verifier(request, '{}')).rejects.toThrow(
      'Connect trigger does not match the connector'
    );
  });

  it('keeps connector out of the forwarded OIDC options', async () => {
    const verifier = createConnectWebhookVerifier({
      connector: 'slack/acme-slack',
    });
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer connect_oidc_token' },
    });

    await expect(verifier(request, '{}')).resolves.toBe(true);
    expect(verifyVercelOidcToken).toHaveBeenCalledWith(
      'connect_oidc_token',
      undefined
    );
  });

  it.each([
    ['no audience', { projectId: '*' as const }],
    [
      'an audience',
      { projectId: '*' as const, audience: 'https://partner.example' },
    ],
    ['an empty ownerId', { projectId: '*' as const, ownerId: '' }],
    [
      'a wildcard ownerId',
      {
        projectId: '*' as const,
        ownerId: '*',
        audience: 'https://partner.example',
      },
    ],
  ])('rejects a wildcard projectId with %s and no trusted ownerId', (_name, options) => {
    expect(() => createConnectWebhookVerifier(options)).toThrow(
      "projectId '*' requires ownerId"
    );
    expect(verifyVercelOidcToken).not.toHaveBeenCalled();
  });

  it('accepts a wildcard projectId pinned to a trusted ownerId', async () => {
    const options = { projectId: '*' as const, ownerId: 'team_123' };
    const verifier = createConnectWebhookVerifier(options);
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer owner_token' },
    });

    await expect(verifier(request, '{}')).resolves.toBe(true);
    expect(verifyVercelOidcToken).toHaveBeenCalledWith('owner_token', options);
  });

  it('accepts an explicit projectId allowlist', async () => {
    const options = { projectId: ['prj_a', 'prj_b'] };
    const verifier = createConnectWebhookVerifier(options);
    const request = new Request('https://example.com/api/webhooks/slack', {
      headers: { authorization: 'Bearer allowlist_token' },
    });

    await expect(verifier(request, '{}')).resolves.toBe(true);
    expect(verifyVercelOidcToken).toHaveBeenCalledWith(
      'allowlist_token',
      options
    );
  });
});

describe('Chat SDK adapter webhook connector pinning', () => {
  const adapters: Array<
    [
      string,
      string,
      (connector: string) => {
        webhookVerifier: (request: Request, body: string) => unknown;
      },
    ]
  > = [
    ['Discord', 'discord/bot', connector => connectDiscordAdapter(connector)],
    ['GitHub', 'github/app', connector => connectGitHubAdapter(connector)],
    ['Linear', 'linear/app', connector => connectLinearAdapter(connector)],
    ['Linq', 'linq/agent', connector => connectLinqAdapter(connector)],
    ['Resend', 'resend/agent', connector => connectResendAdapter(connector)],
    [
      'Sendblue',
      'sendblue/agent',
      connector => connectSendblueAdapter(connector),
    ],
    ['Slack', 'slack/bot', connector => connectSlackAdapter(connector)],
    [
      'Teams',
      'microsoft-teams/bot',
      connector => connectTeamsAdapter(connector),
    ],
  ];

  beforeEach(() => {
    vi.mocked(verifyVercelOidcToken).mockReset();
  });

  it.each(
    adapters
  )('%s pins webhooks to its connector and matches signed trigger.projectUid', async (_name, connector, build) => {
    const verify = build(connector).webhookVerifier;
    const request = new Request('https://example.com/api/webhooks/chat', {
      headers: { authorization: 'Bearer forwarded_token' },
    });

    vi.mocked(verifyVercelOidcToken).mockResolvedValueOnce(
      verified({
        aud: 'https://vercel.com/acme',
        trigger: {
          id: 'scl_aliased',
          uid: `${connector}-team-uid`,
          projectUid: connector,
          type: 'chat',
          service: 'chat',
        },
      })
    );
    await expect(verify(request, '{}')).resolves.toBe(true);

    vi.mocked(verifyVercelOidcToken).mockResolvedValueOnce(
      verified({
        aud: 'https://vercel.com/acme',
        trigger: {
          id: 'scl_other',
          uid: `${connector}-other`,
          type: 'chat',
          service: 'chat',
        },
      })
    );
    await expect(verify(request, '{}')).rejects.toThrow(
      'Connect trigger does not match the connector'
    );
  });
});
