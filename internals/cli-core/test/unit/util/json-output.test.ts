import { describe, expect, it, vi } from 'vitest';
import { client } from '../../mocks/client';
import { readJsonError } from '../../helpers/read-json-output';
import output from '../../../src/output-manager';
import {
  jsonNextStep,
  runWithJsonOutput,
  writeJsonResult,
  writeJsonUsageError,
} from '../../../src/util/json-output';
import { outputAgentError } from '../../../src/util/agent-output';

describe('json-output', () => {
  describe('writeJsonResult', () => {
    it('writes one line when stdout is not a terminal', () => {
      client.stdout.isTTY = false;
      writeJsonResult(client, { project: { id: 'prj_1' }, outcome: 'linked' });

      expect(client.stdout.getFullOutput()).toEqual(
        '{"project":{"id":"prj_1"},"outcome":"linked"}\n'
      );
    });
  });

  describe('jsonNextStep', () => {
    it('keeps the global options of the run', () => {
      client.setArgv('promote', 'dpl_1', '--scope', 'acme', '--json');

      expect(
        jsonNextStep(client, ['inspect', 'dpl_1'], 'Inspect the deployment')
      ).toEqual({
        command: 'vercel inspect dpl_1 --scope acme',
        argv: ['vercel', 'inspect', 'dpl_1', '--scope', 'acme'],
        when: 'Inspect the deployment',
      });
    });

    it('adds --token VERCEL_TOKEN when it keeps --api from a run with --token', () => {
      // Run:    vercel promote dpl_1 --api https://api.example.test --token secret-token
      // Before: vercel inspect dpl_1 --api https://api.example.test
      //         (authenticates with VERCEL_TOKEN or the saved login)
      // After:  vercel inspect dpl_1 --api https://api.example.test --token VERCEL_TOKEN
      client.setArgv(
        'promote',
        'dpl_1',
        '--api',
        'https://api.example.test',
        '--token',
        'secret-token'
      );

      const step = jsonNextStep(client, ['inspect', 'dpl_1']);
      expect(step.command).toBe(
        'vercel inspect dpl_1 --api https://api.example.test --token VERCEL_TOKEN'
      );
      expect(step.argv).toEqual([
        'vercel',
        'inspect',
        'dpl_1',
        '--api',
        'https://api.example.test',
        '--token',
        'VERCEL_TOKEN',
      ]);
      expect(JSON.stringify(step)).not.toContain('secret-token');
    });
  });

  describe('runWithJsonOutput', () => {
    it('writes agent errors to stderr on one line', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      await expect(
        runWithJsonOutput(client, async () => {
          outputAgentError(client, {
            status: 'error',
            reason: 'not_found',
            message: 'Not found.',
          });
          return 1;
        })
      ).rejects.toThrow('exit');
      exitSpy.mockRestore();

      expect(readJsonError(client)).toMatchObject({
        status: 'error',
        reason: 'not_found',
        message: 'Not found.',
      });
    });

    it('reports a failure that only printed human copy', async () => {
      const exitCode = await runWithJsonOutput(client, async () => {
        output.error('Invalid timeout "foo"');
        return 1;
      });

      expect(exitCode).toEqual(1);
      expect(readJsonError(client)).toMatchObject({
        status: 'error',
        reason: 'command_failed',
        message: 'Invalid timeout "foo"',
      });
    });

    it('reports a thrown error', async () => {
      const exitCode = await runWithJsonOutput(client, async () => {
        throw new Error('boom');
      });

      expect(exitCode).toEqual(1);
      expect(readJsonError(client)).toMatchObject({
        status: 'error',
        reason: 'internal_error',
        message: 'boom',
      });
    });
  });

  describe('writeJsonUsageError', () => {
    it('writes invalid_arguments and exits 2', () => {
      expect(
        writeJsonUsageError(client, new Error('unknown or unexpected option'))
      ).toEqual(2);

      expect(readJsonError(client)).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: 'unknown or unexpected option',
      });
    });
  });
});
