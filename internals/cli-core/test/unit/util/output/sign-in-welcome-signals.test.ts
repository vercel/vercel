import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Windows doesn't deliver POSIX process signals to JavaScript handlers.
describe.runIf(process.platform !== 'win32')(
  'welcome signal-exit integration',
  () => {
    it.each([
      'SIGTERM',
      'SIGHUP',
      'SIGINT',
    ])('restores normal %s termination with another signal owner', async signal => {
      const moduleUrl = new URL(
        '../../../../src/util/output/sign-in-welcome.ts',
        import.meta.url
      ).href;
      const source = `
      import { Writable } from 'node:stream';
      import onExit from 'signal-exit';
      import { createSignInWelcome } from ${JSON.stringify(moduleUrl)};
      onExit(() => process.stdout.write('EXIT\\n'));
      const stream = Object.assign(new Writable({write(_chunk, _encoding, done) {done();}}),
        {columns:80, rows:55, isTTY:true});
      const welcome = createSignInWelcome(stream, async () => {process.stdout.write('CLOSED\\n');});
      setTimeout(() => {
        if (${JSON.stringify(signal)} === 'SIGINT') void welcome.finish('Logged in\\n');
        process.kill(process.pid, ${JSON.stringify(signal)});
      }, 400);
      setTimeout(() => process.exit(42), 2000);
    `;
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', '--input-type=module', '-e', source],
        {
          cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 4000,
          killSignal: 'SIGKILL',
        }
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', data => {
        stdout += data;
      });
      child.stderr.on('data', data => {
        stderr += data;
      });
      const result = await new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
      }>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => resolve({ code, signal }));
      });
      expect(result, stderr).toEqual({ code: null, signal });
      expect(stdout).toContain('CLOSED\n');
      expect(stdout).toContain('EXIT\n');
    });
  }
);
