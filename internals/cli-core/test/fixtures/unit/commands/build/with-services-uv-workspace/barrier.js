// Records that this service's build started, then waits for every other
// service's build to start too. It only passes when the builds overlap.
const fs = require('node:fs');
const path = require('node:path');

const [self, ...others] = process.argv.slice(2);
const dir = path.join(__dirname, '.barrier');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, self), '');

const deadline = Date.now() + 120_000;
const timer = setInterval(() => {
  if (others.every(other => fs.existsSync(path.join(dir, other)))) {
    clearInterval(timer);
    const message = `${self} built alongside ${others.join(', ')}`;
    fs.writeFileSync(path.join(dir, `${self}.result`), message);
    console.log(message);
  } else if (Date.now() > deadline) {
    clearInterval(timer);
    console.error(`${self} never saw ${others.join(', ')} start building`);
    process.exit(1);
  }
}, 50);
