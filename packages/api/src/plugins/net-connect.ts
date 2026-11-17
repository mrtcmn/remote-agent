import { Elysia, t } from 'elysia';
import type { Socket } from 'bun';
import { requestAddress } from '../auth/middleware';
import { resolveCallerUserId } from './machine-proxy';
import { tcpOut } from '../services/net/socks';

export const NET_CONNECT_PATH = '/net-connect';
/** The first frame, as text, after the TCP connection is open. Data frames are binary. */
export const NET_CONNECT_READY = 'ok';

interface Conn { socket: Socket; out: ReturnType<typeof tcpOut> }
// null = the TCP connection is not open yet. No entry = the WebSocket is closed.
const conns = new Map<object, Conn | null>();
const key = (ws: { raw?: object }) => (ws.raw as object) ?? (ws as object);

/**
 * Opens a TCP connection from THIS machine for its owner: the browser panel of
 * the owner's desktop app sends its traffic here, so `localhost` in that panel
 * is this machine. Same login as every other machine call. It gives no more
 * than the owner's terminal on this machine already does.
 */
export const netConnect = new Elysia({ name: 'net-connect' }).ws(NET_CONNECT_PATH, {
  idleTimeout: 960,
  query: t.Object({ host: t.String(), port: t.Numeric() }),
  async beforeHandle({ request, server, set }) {
    if (!(await resolveCallerUserId(request, requestAddress(server, request)))) {
      set.status = 401;
      return 'Unauthorized';
    }
  },
  async open(ws) {
    const { host, port } = ws.data.query;
    const k = key(ws);
    const raw = ws.raw as { send(d: string | Uint8Array): void };
    const shut = (code: number, reason: string) => { try { ws.close(code, reason); } catch { /* closed */ } };
    conns.set(k, null);
    try {
      const socket = await Bun.connect({
        hostname: host,
        port,
        socket: {
          data(_s, d) { try { raw.send(d); } catch { /* closed */ } },
          drain() { conns.get(k)?.out.drain(); },
          close() { shut(1000, 'Closed'); },
          error() { shut(1011, 'TCP error'); },
        },
      });
      if (!conns.has(k)) return void socket.end(); // The caller left while we connected.
      conns.set(k, { socket, out: tcpOut(socket) });
      raw.send(NET_CONNECT_READY);
    } catch (err) {
      conns.delete(k);
      shut(1011, (err as Error).message.slice(0, 100));
    }
  },
  message(ws, message) {
    const conn = conns.get(key(ws));
    if (!conn) return;
    if (message instanceof ArrayBuffer) conn.out.write(new Uint8Array(message));
    else if (message instanceof Uint8Array) conn.out.write(message);
  },
  close(ws) {
    const k = key(ws);
    const conn = conns.get(k);
    conns.delete(k);
    try { conn?.socket.end(); } catch { /* closed */ }
  },
});
