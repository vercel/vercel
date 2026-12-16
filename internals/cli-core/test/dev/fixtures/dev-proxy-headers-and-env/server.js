require('http')
  .createServer((req, res) => {
    res.end(JSON.stringify({ headers: req.headers, env: process.env }));
  })
  .listen(process.env.PORT);
