const { createServer } = require('node:http');

createServer((_req, res) => {
  res.statusCode = 200;
  res.end('hello from api');
}).listen(3000);
