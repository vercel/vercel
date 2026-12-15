const { createServer } = require('node:http');
const { greet } = require('shared');

createServer((_req, res) => {
  res.statusCode = 200;
  res.end(greet('web index'));
}).listen(3000);
