/** SOCKS5 (RFC 1928): the CONNECT command with no login. The browser panel needs no more. */
export interface SocksRequest { host: string; port: number; size: number }

/** VER NMETHODS METHODS. Returns its length; 0 = need more bytes; -1 = not SOCKS5. */
export function greetingSize(b: Uint8Array): number {
  if (b.length < 2) return 0;
  if (b[0] !== 5) return -1;
  return b.length >= 2 + b[1] ? 2 + b[1] : 0;
}

/** VER CMD RSV ATYP ADDR PORT. null = need more bytes. Throws on a command we do not serve. */
export function parseRequest(b: Uint8Array): SocksRequest | null {
  if (b.length < 5) return null;
  if (b[0] !== 5 || b[1] !== 1) throw new Error('Only SOCKS5 CONNECT is served');
  let host: string;
  let end: number;
  if (b[3] === 1) {
    end = 8;
    if (b.length < end + 2) return null;
    host = Array.from(b.subarray(4, 8)).join('.');
  } else if (b[3] === 3) {
    end = 5 + b[4];
    if (b.length < end + 2) return null;
    host = new TextDecoder().decode(b.subarray(5, end));
  } else if (b[3] === 4) {
    end = 20;
    if (b.length < end + 2) return null;
    const groups: string[] = [];
    for (let i = 4; i < 20; i += 2) groups.push(((b[i] << 8) | b[i + 1]).toString(16));
    host = groups.join(':');
  } else {
    throw new Error(`Unknown address type ${b[3]}`);
  }
  return { host, port: (b[end] << 8) | b[end + 1], size: end + 2 };
}

export const NO_AUTH = Uint8Array.of(5, 0);
export const REPLY_OK = Uint8Array.of(5, 0, 0, 1, 0, 0, 0, 0, 0, 0);
export const REPLY_FAIL = Uint8Array.of(5, 5, 0, 1, 0, 0, 0, 0, 0, 0);

/**
 * Bun's socket.write can take only a part of a chunk; the remainder waits for `drain`.
 * ponytail: the queue has no limit. A fast source and a slow sink fill memory;
 * add pause/resume on the source if a large download shows that.
 */
export function tcpOut(socket: { write(d: Uint8Array): number }) {
  let pending: Uint8Array[] = [];
  return {
    write(d: Uint8Array) {
      // slice(): the caller's buffer is valid only during its own callback.
      if (pending.length) return void pending.push(d.slice());
      const n = socket.write(d);
      if (n < d.length) pending.push(d.slice(Math.max(n, 0)));
    },
    drain() {
      while (pending.length) {
        const d = pending[0];
        const n = socket.write(d);
        if (n < 0) return void (pending = []);
        if (n < d.length) return void (pending[0] = d.subarray(n));
        pending.shift();
      }
    },
  };
}
