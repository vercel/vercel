// api's custom install: reinstall the workspace from scratch with `npm ci`,
// as some projects do. It first records whether web-worker's build had
// already finished when this install started.
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const markers = path.join(__dirname, '.markers');
fs.mkdirSync(markers, { recursive: true });
const deadline = Date.now() + 5_000;
while (
  !fs.existsSync(path.join(markers, 'web-worker-started')) &&
  Date.now() < deadline
) {
  execSync('node -e "setTimeout(() => {}, 50)"');
}
fs.writeFileSync(
  path.join(markers, 'api-install-started'),
  fs.existsSync(path.join(markers, 'web-worker-finished'))
    ? 'after web-worker finished'
    : 'while web-worker was building'
);
execSync('npm ci --no-audit --no-fund', { stdio: 'inherit' });
fs.writeFileSync(path.join(markers, 'api-reinstalled'), '');
