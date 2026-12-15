const { existsSync, readFileSync } = require('node:fs');
const { createServer } = require('node:http');

createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      kept: readFileSync('kept.txt', 'utf8').trim(),
      ignoredFilePresent: existsSync('ignored.txt'),
    })
  );
}).listen(Number(process.env.PORT) || 3000);
