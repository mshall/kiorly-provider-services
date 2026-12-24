'use strict';
// Tiny control server shared by the two product agents: the driver posts {cmd, args}; the agent runs it against its own REAL application and database.
const { createServer } = require('node:http');
module.exports = (commands) => new Promise((resolve) => {
  const s = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body ?? null)); };
      try {
        const { cmd, args } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!commands[cmd]) return send(404, { message: `unknown command ${cmd}` });
        send(200, await commands[cmd](args ?? {}));
      } catch (e) {
        send(500, { message: e.message, response: e.getResponse ? e.getResponse() : undefined, status: e.getStatus ? e.getStatus() : undefined });
      }
    });
  });
  s.listen(0, '127.0.0.1', () => { process.stdout.write(`AGENT_READY ${s.address().port}\n`); resolve(s); });
});
