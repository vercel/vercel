import { describe, expect, it } from 'vitest';
import { normalizeFunctionTriggers } from '../src/function-triggers';

const triggers = [{ type: 'queue/v2beta' as const, topic: 'orders' }];

describe('normalizeFunctionTriggers', () => {
  it('renames triggers to experimentalTriggers in functions and service functions', () => {
    const fileName = Symbol('fileName');
    const config = {
      [fileName]: 'vercel.json',
      functions: { 'api/a.js': { memory: 1024, triggers } },
      services: {
        web: { root: 'web', functions: { 'api/b.js': { triggers } } },
      },
      experimentalServicesV2: {
        jobs: { functions: { 'api/c.js': { triggers } } },
      },
    };

    expect(normalizeFunctionTriggers(config)).toEqual({
      [fileName]: 'vercel.json',
      functions: {
        'api/a.js': { memory: 1024, experimentalTriggers: triggers },
      },
      services: {
        web: {
          root: 'web',
          functions: { 'api/b.js': { experimentalTriggers: triggers } },
        },
      },
      experimentalServicesV2: {
        jobs: { functions: { 'api/c.js': { experimentalTriggers: triggers } } },
      },
    });
    expect(config.functions['api/a.js']).toHaveProperty('triggers');
  });

  it('keeps experimentalTriggers and functions that set both as they are', () => {
    const config = {
      functions: {
        'api/a.js': { experimentalTriggers: triggers },
        'api/b.js': { triggers, experimentalTriggers: triggers },
      },
    };

    expect(normalizeFunctionTriggers(config)).toEqual(config);
  });
});
