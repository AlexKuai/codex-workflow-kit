import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { Duplex, PassThrough } from 'node:stream';
import WebSocket from '../../.agents/skills/kit/scripts/vendor/ws-client.cjs';

// Exercise the native proxy's actual WebSocket-over-stdio wire format without
// opening a listener or connecting to a user's daemon.
export function daemonFixture() {
  const input = new PassThrough();
  const wire = Duplex.from({ readable: process.stdin, writable: process.stdout });
  wire.setTimeout = wire.setNoDelay = () => wire;
  const http = createServer();
  const ws = new WebSocket(null, null, { autoPong: true });
  http.on('upgrade', (request, socket, head) => {
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    ws.setSocket(socket, head, { maxPayload: 16 * 1024 * 1024 });
    ws.on('message', bytes => input.write(bytes.toString() + '\n'));
    ws.on('close', () => input.end());
  });
  http.emit('connection', wire);
  return { input, send: message => ws.send(JSON.stringify(message)) };
}
