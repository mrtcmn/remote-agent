import { afterAll, expect, test } from 'bun:test';
import { startPanelProxy } from './panel-proxy';

// A tiny HTTP server stands in for "a dev server on some machine".
const site = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('hello') });
const remoteCalls: string[] = [];
const proxy = startPanelProxy({
  port: 0,
  ownPorts: [],
  ready: 'ok',
  // The fake remote machine: it opens the connection itself and says ok first.
  openRemote: async (_route, host, port, handlers) => {
    remoteCalls.push(`${host}:${port}`);
    const tcp = await Bun.connect({
      hostname: host, port,
      socket: { data(_s, d) { handlers.message(d.slice()); }, close() { handlers.close(1000, ''); } },
    });
    handlers.message('ok');
    return { send: (d) => void tcp.write(d as Uint8Array), close: () => tcp.end() };
  },
});
afterAll(() => { proxy.stop(); site.stop(true); });

/** GET / through the SOCKS proxy, with a host name, like Chromium does. */
function get(): Promise<string> {
  return new Promise((resolve, reject) => {
    let step = 0; let text = '';
    const name = new TextEncoder().encode('localhost');
    Bun.connect({
      hostname: '127.0.0.1', port: proxy.port,
      socket: {
        open(s) { s.write(Uint8Array.of(5, 1, 0)); },
        data(s, d) {
          if (step === 0) { step = 1; s.write(Uint8Array.of(5, 1, 0, 3, name.length, ...name, site.port! >> 8, site.port! & 255)); }
          else if (step === 1) {
            if (d[1] !== 0) return reject(new Error(`socks reply ${d[1]}`));
            step = 2; s.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
          } else { text += d.toString(); if (text.includes('hello')) { resolve(text); s.end(); } }
        },
        close() { reject(new Error(`closed at step ${step}`)); },
      },
    }).catch(reject);
  });
}

test('no route: the connection is made from this machine', async () => {
  expect(await get()).toContain('hello');
  expect(remoteCalls).toEqual([]);
});

test('a route: the connection is made by that machine', async () => {
  proxy.setRoute({ machineId: 'm1', userId: 'u1' });
  expect(await get()).toContain('hello');
  expect(remoteCalls).toEqual([`localhost:${site.port}`]);
});

test('a new route closes the connections of the old one', async () => {
  const closed = new Promise<void>((resolve) => {
    void Bun.connect({ hostname: '127.0.0.1', port: proxy.port, socket: { open(s) { s.write(Uint8Array.of(5, 1, 0)); }, data() { proxy.setRoute(null); }, close() { resolve(); } } });
  });
  await closed;
});
