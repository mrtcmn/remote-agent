import { describe, expect, test } from 'bun:test';
import { greetingSize, parseRequest, tcpOut } from './socks';

describe('socks', () => {
  test('greeting', () => {
    expect(greetingSize(Uint8Array.of(5))).toBe(0);
    expect(greetingSize(Uint8Array.of(5, 2, 0))).toBe(0);
    expect(greetingSize(Uint8Array.of(5, 1, 0))).toBe(3);
    expect(greetingSize(Uint8Array.of(4, 1, 0))).toBe(-1);
  });

  test('request: a host name, IPv4, IPv6, and a short buffer', () => {
    const name = new TextEncoder().encode('localhost');
    const req = Uint8Array.of(5, 1, 0, 3, name.length, ...name, 0x0b, 0xb8);
    expect(parseRequest(req)).toEqual({ host: 'localhost', port: 3000, size: req.length });
    expect(parseRequest(req.subarray(0, req.length - 1))).toBeNull();
    expect(parseRequest(Uint8Array.of(5, 1, 0, 1, 10, 0, 0, 7, 0x01, 0xbb))).toEqual({ host: '10.0.0.7', port: 443, size: 10 });
    const v6 = new Uint8Array(22);
    v6.set([5, 1, 0, 4]); v6[19] = 1; v6[21] = 80;
    expect(parseRequest(v6)).toEqual({ host: '0:0:0:0:0:0:0:1', port: 80, size: 22 });
    expect(() => parseRequest(Uint8Array.of(5, 2, 0, 1, 0))).toThrow();
  });

  test('tcpOut keeps the bytes the socket did not take, in order', () => {
    const got: number[] = [];
    let room = 2;
    const out = tcpOut({ write(d) { const n = Math.min(room, d.length); got.push(...d.subarray(0, n)); room -= n; return n; } });
    out.write(Uint8Array.of(1, 2, 3));
    out.write(Uint8Array.of(4));
    expect(got).toEqual([1, 2]);
    room = 10;
    out.drain();
    expect(got).toEqual([1, 2, 3, 4]);
  });
});
