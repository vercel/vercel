import { describe, expect, it } from 'vitest';
import { kmsSuggestion } from '../../../../src/util/kms/args';

const argv = (...args: string[]) => ['node', 'vercel', 'kms', ...args];

describe('kmsSuggestion', () => {
  it('requires the credential for a custom API origin', () => {
    const suggestion = kmsSuggestion(
      'kms inspect iss_1',
      argv(
        'activate-key',
        'iss_1',
        '--api',
        'https://alt.example',
        '--token',
        'secret'
      )
    );
    expect(suggestion).toEqual(
      'vercel kms inspect iss_1 --api https://alt.example --token VERCEL_TOKEN'
    );
    expect(suggestion).not.toContain('secret');
  });

  it('drops the credential when no custom origin is kept', () => {
    expect(
      kmsSuggestion('kms inspect iss_1', argv('--token', 'secret'))
    ).toEqual('vercel kms inspect iss_1');
  });

  it('keeps a custom origin that came without a credential', () => {
    expect(
      kmsSuggestion('kms inspect iss_1', argv('--api', 'https://alt.example'))
    ).toEqual('vercel kms inspect iss_1 --api https://alt.example');
  });

  it('keeps a custom origin given with --api=', () => {
    expect(
      kmsSuggestion(
        'kms inspect iss_1',
        argv('--api=https://alt.example', '--token', 'secret')
      )
    ).toContain('--api=https://alt.example --token VERCEL_TOKEN');
  });

  it('detects attached and short credential flags', () => {
    for (const form of [
      ['--token=secret'],
      ['-t', 'secret'],
      ['-tsecret'],
      ['-dt', 'secret'],
    ]) {
      expect(
        kmsSuggestion(
          'kms inspect iss_1',
          argv('--api', 'https://alt.example', ...form)
        )
      ).toContain('--token VERCEL_TOKEN');
    }
  });

  it('ignores a credential that belongs to another program', () => {
    expect(
      kmsSuggestion(
        'kms inspect iss_1',
        argv('--api', 'https://alt.example', '--', '--token', 'secret')
      )
    ).toEqual('vercel kms inspect iss_1 --api https://alt.example');
  });
});
