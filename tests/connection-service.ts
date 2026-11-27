import { once } from 'node:events';
import { createServer } from 'node:https';
import { generate } from 'selfsigned';
import { WebSocketServer } from 'ws';
import { siteUrl } from './fixture.ts';

const port = 4523;
export const trackerOrigin = `wss://localhost:${port}`;
export const roomOrigin = `https://localhost:${port}`;
export const unlistedTrackerOrigin = `wss://127.0.0.1:${port}`;
export const unlistedRoomOrigin = `https://127.0.0.1:${port}`;

export async function startConnectionService() {
  const { private: key, cert } = await generate([{ name: 'commonName', value: 'localhost' }], {
    keyType: 'ec', algorithm: 'sha256',
    extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }] }],
  });
  const server = createServer({ key, cert }, (_request, response) => {
    response.writeHead(200, { 'Access-Control-Allow-Origin': siteUrl, 'Content-Type': 'text/plain' });
    response.end('room ready');
  });
  const tracker = new WebSocketServer({ server });
  tracker.on('connection', socket => {
    socket.send('tracker ready');
    socket.close();
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return async () => {
    tracker.close();
    for (const client of tracker.clients) client.terminate();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };
}
