// "web" and "web-worker" share services/web, so both run this build script.
// The second one reuses the first one's install and records when it starts
// and finishes. While it runs, it gives api's reinstall (`npm ci`, which
// deletes the workspace node_modules) a chance to start, then loads its
// workspace dependency.
const fs = require('node:fs');
const path = require('node:path');

const markers = path.join(__dirname, '.markers');
fs.mkdirSync(markers, { recursive: true });
const first = path.join(markers, 'web-built');
if (!fs.existsSync(first)) {
  fs.writeFileSync(first, '');
  process.exit(0);
}

fs.writeFileSync(path.join(markers, 'web-worker-started'), '');
const deadline = Date.now() + 5_000;
const timer = setInterval(() => {
  const apiReinstalled = fs.existsSync(path.join(markers, 'api-reinstalled'));
  if (!apiReinstalled && Date.now() < deadline) return;
  clearInterval(timer);
  try {
    require.resolve('shared', { paths: [process.cwd()] });
  } catch {
    console.error('shared is gone: api reinstalled while web-worker built');
    process.exit(1);
  }
  fs.writeFileSync(path.join(markers, 'web-worker-finished'), '');
}, 50);
