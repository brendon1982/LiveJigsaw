import { createServer } from 'vite';

const host = '127.0.0.1';
const server = await createServer({ server: { host, port: 0 } });
await server.listen();
process.send(`http://${host}:${server.httpServer.address().port}`);
