import { describe, expect, it } from 'vitest';
import { OPENAPI_URL } from '../../../../src/util/openapi/constants';
import { readSpecResponse } from '../../../../src/util/openapi/read-spec-response';

describe('readSpecResponse', () => {
  it('parses a JSON body', async () => {
    await expect(
      readSpecResponse(new Response('{"openapi":"3.0.3"}'), OPENAPI_URL)
    ).resolves.toEqual({ openapi: '3.0.3' });
  });

  it('rejects a response whose content-length exceeds the byte limit', async () => {
    const response = new Response('{}', {
      headers: { 'content-length': '11' },
    });

    await expect(readSpecResponse(response, OPENAPI_URL, 10)).rejects.toThrow(
      `OpenAPI spec from ${OPENAPI_URL} exceeds the 10 byte limit.`
    );
  });

  it('rejects responses that exceed the byte limit while streaming', async () => {
    const response = new Response('12345678901');

    await expect(readSpecResponse(response, OPENAPI_URL, 10)).rejects.toThrow(
      `OpenAPI spec from ${OPENAPI_URL} exceeds the 10 byte limit.`
    );
  });

  it('rejects a response without a body', async () => {
    await expect(
      readSpecResponse(new Response(null, { status: 200 }), OPENAPI_URL)
    ).rejects.toThrow(
      `OpenAPI spec from ${OPENAPI_URL} returned an empty response.`
    );
  });
});
