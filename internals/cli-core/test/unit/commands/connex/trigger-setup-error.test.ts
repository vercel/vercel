import { beforeEach, describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import { printTriggerSetupError } from '../../../../src/util/connex/trigger-setup';
import { APIError } from '../../../../src/util/errors-ts';
import { Response } from '../../../../src/util/fetch-primitives';

describe('trigger setup error diagnostics', () => {
  beforeEach(() => client.reset());

  describe.each([false, true])('API credentials (JSON: %s)', json => {
    const credential = 'private-"token\\with\ncontrols';
    it.each([
      credential,
      JSON.stringify(credential),
      encodeURIComponent(credential),
      Buffer.from(credential).toString('base64'),
    ])('never renders an API message containing %j', value => {
      const error = new APIError(
        `Rejected credential: ${value}\u001b[2J`,
        new Response(null, { status: 400 }),
        { code: 'bad_request', token: 'response-secret' }
      );
      printTriggerSetupError(client, error, json);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('The connector or trigger input is invalid.');
      expect(stderr).not.toContain('Rejected credential');
      expect(stderr).not.toContain(value);
      expect(stderr).not.toContain('response-secret');
      expect(stderr).not.toContain('\u001b[2J');
      if (json)
        expect(JSON.parse(stderr).message).toBe(
          'Could not create the connector. The connector or trigger input is invalid.'
        );
    });
  });

  it.each([
    [400, 'bad_request', 'The connector or trigger input is invalid.'],
    [
      409,
      'conflict',
      'The request conflicts with an existing connector or trigger setup.',
    ],
    [401, 'not_authorized', 'Authentication was rejected.'],
    [403, 'forbidden', 'Access was denied.'],
    [422, 'unprocessable_entity', 'The API rejected the request.'],
    [500, 'internal_error', 'Trigger setup failed.'],
  ])('reports safe diagnostics for HTTP %i / %s', (status, code, message) => {
    printTriggerSetupError(
      client,
      {
        status,
        code,
        message: 'private-token',
        serverMessage: 'private-token',
        cause: new Error('private-token'),
        body: { authToken: 'private-token' },
      },
      false
    );
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(message);
    expect(stderr).toContain(`HTTP Status: ${status}`);
    expect(stderr).toContain(`API Code: ${code}`);
    expect(stderr).not.toContain('private-token');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    false,
    true,
  ])('hides unknown codes and raw payloads (JSON: %s)', json => {
    printTriggerSetupError(
      client,
      { status: 418, code: 'private-token', message: 'private-token' },
      json
    );
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('The API rejected the request.');
    expect(stderr).not.toContain('private-token');
    if (json)
      expect(JSON.parse(stderr)).toMatchObject({
        status: 'error',
        reason: 'api_error',
        data: { status: 418 },
      });
    else expect(stderr).not.toContain('API Code:');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    undefined,
    null,
    'private-token',
    new Error('private-token'),
    { status: 'private-token' },
    { status: 999 },
    { status: 400.5 },
  ])('handles network and malformed errors without leaking values', error => {
    printTriggerSetupError(client, error, true);
    expect(JSON.parse(client.stderr.getFullOutput())).toEqual({
      status: 'error',
      reason: 'api_error',
      message: 'Could not create the connector. Trigger setup failed.',
      data: {},
    });
  });

  it('includes safe codes and recovery hints in JSON', () => {
    printTriggerSetupError(
      client,
      { status: 409, code: 'conflict', message: 'private-token' },
      true
    );
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      data: { status: 409, code: 'conflict' },
      hint: 'Check existing connectors and the requested name before trying again.',
    });
  });
});
