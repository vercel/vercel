// CI's setup-go pins an older Go with GOTOOLCHAIN=local.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.platform === 'win32') {
  console.log('The drive mount helper does not build on Windows.');
} else {
  execFileSync('go', ['test', '-count=1', './...'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    stdio: 'inherit',
    env: { ...process.env, CGO_ENABLED: '0', GOTOOLCHAIN: 'auto' },
  });
}
