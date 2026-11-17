import type { Socket, TCPSocketListener } from 'bun';
import { greetingSize, parseRequest, NO_AUTH, REPLY_OK, REPLY_FAIL, tcpOut } from './socks';

/** Whose network the browser panel uses. null = this machine. */
export type PanelRoute = { machineId: string; userId: string } | null;

interface Channel { send(d: string | Uint8Array): void; close(code?: number, reason?: string): void }
interface Handlers { message: (d: string | Uint8Array) => void; close: (code: number, reason: string) => void }

export interface PanelProxyDeps {
  port: number;
  /** Loopback ports that are always this machine: the panel's own CDP and DevTools. */
  ownPorts: number[];
  /** Opens host:port from the route's machine. It sends `ready` as text, then binary data. */
  openRemote: (route: NonNullable<PanelRoute>, host: string, port: number, handlers: Handlers) => Channel | Promise<Channel>;
  ready: string;
}

interface Conn {
  stage: 'greet' | 'request' | 'connecting' | 'open' | 'closed';
  buf: Uint8Array;
  out: ReturnType<typeof tcpOut>;
  up: Channel | null;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '0:0:0:0:0:0:0:1']);

/**
 * The SOCKS5 proxy of the desktop app's browser panel. Chromium takes one proxy
 * for the whole process (chromiumFlags in packages/desktop/electrobun.config.ts),
 * so the route is chosen here, per connection, from the session the user views.
 * ponytail: one route for all panels. Two panels for two machines at the same
 * moment need a proxy per view, which Electrobun does not have.
 */
export function startPanelProxy(deps: PanelProxyDeps) {
  let route: PanelRoute = null;
  const live = new Set<Socket<Conn>>();

  const end = (s: Socket<Conn>, reply?: Uint8Array) => {
    if (s.data.stage === 'closed') return;
    if (reply) s.write(reply);
    s.end();
  };

  async function connect(s: Socket<Conn>, host: string, port: number) {
    const c = s.data;
    const opened = (up: Channel) => {
      if (c.stage === 'closed') return up.close();
      c.up = up;
    };
    const ready = () => {
      if (c.stage !== 'connecting') return;
      c.stage = 'open';
      s.write(REPLY_OK);
    };
    try {
      if (!route || (LOOPBACK.has(host) && deps.ownPorts.includes(port))) {
        let upOut: ReturnType<typeof tcpOut> | null = null;
        const tcp = await Bun.connect({
          hostname: host,
          port,
          socket: {
            data(_u, d) { c.out.write(d); },
            drain() { upOut?.drain(); },
            close() { end(s); },
            error() { end(s); },
          },
        });
        upOut = tcpOut(tcp);
        const out = upOut;
        opened({ send: (d) => out.write(d as Uint8Array), close: () => tcp.end() });
        ready();
      } else {
        opened(await deps.openRemote(route, host, port, {
          message: (d) => {
            if (typeof d === 'string') { if (d === deps.ready) ready(); } else c.out.write(d);
          },
          close: () => end(s, c.stage === 'connecting' ? REPLY_FAIL : undefined),
        }));
      }
    } catch {
      end(s, REPLY_FAIL);
    }
  }

  const listener: TCPSocketListener<Conn> = Bun.listen<Conn>({
    hostname: '127.0.0.1',
    port: deps.port,
    socket: {
      open(s) {
        s.data = { stage: 'greet', buf: new Uint8Array(0), out: tcpOut(s), up: null };
        live.add(s);
      },
      data(s, d) {
        const c = s.data;
        if (c.stage === 'open') return c.up?.send(d.slice());
        if (c.stage !== 'greet' && c.stage !== 'request') return;
        const buf = new Uint8Array(c.buf.length + d.length);
        buf.set(c.buf);
        buf.set(d, c.buf.length);
        c.buf = buf;
        if (c.stage === 'greet') {
          const n = greetingSize(c.buf);
          if (n < 0) return end(s);
          if (!n) return;
          c.buf = c.buf.subarray(n);
          c.stage = 'request';
          s.write(NO_AUTH);
        }
        try {
          const req = parseRequest(c.buf);
          if (!req) return;
          c.stage = 'connecting';
          void connect(s, req.host, req.port);
        } catch {
          end(s, REPLY_FAIL);
        }
      },
      drain(s) { s.data.out.drain(); },
      close(s) {
        s.data.stage = 'closed';
        live.delete(s);
        try { s.data.up?.close(); } catch { /* closed */ }
      },
      error(s) { end(s); },
    },
  });

  return {
    port: listener.port,
    route: () => route,
    /** Chromium keeps idle connections for reuse; a new route must not get the old ones. */
    setRoute(next: PanelRoute) {
      if (next?.machineId === route?.machineId) return;
      route = next;
      for (const s of live) end(s);
    },
    stop: () => listener.stop(true),
  };
}

/** Set by index.ts in local mode. null on a server: it has no panel. */
export const panelProxy: { current: ReturnType<typeof startPanelProxy> | null } = { current: null };
