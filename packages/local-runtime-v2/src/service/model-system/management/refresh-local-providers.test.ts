import { describe, expect, it } from 'vitest';

import { isLocalBaseUrl } from './refresh-local-providers.js';

describe('isLocalBaseUrl', () => {
  it('accepts loopback hosts', () => {
    expect(isLocalBaseUrl('http://127.0.0.1:1234/v1')).toBe(true);
    expect(isLocalBaseUrl('http://localhost:1234/v1')).toBe(true);
    expect(isLocalBaseUrl('http://[::1]:1234/v1')).toBe(true);
  });

  it('accepts Tailscale/CGNAT 100.64.0.0/10 hosts', () => {
    expect(isLocalBaseUrl('http://100.100.10.20:1234/v1')).toBe(true);
    expect(isLocalBaseUrl('http://100.64.0.1:1234/v1')).toBe(true);
    expect(isLocalBaseUrl('http://100.127.255.255:1234/v1')).toBe(true);
  });

  it('rejects IPv4 just outside 100.64.0.0/10', () => {
    expect(isLocalBaseUrl('http://100.63.0.1:1234/v1')).toBe(false);
    expect(isLocalBaseUrl('http://100.128.0.1:1234/v1')).toBe(false);
    expect(isLocalBaseUrl('http://101.64.0.1:1234/v1')).toBe(false);
  });

  it('accepts RFC1918 private hosts', () => {
    expect(isLocalBaseUrl('http://10.0.0.5:1234/v1')).toBe(true);
    expect(isLocalBaseUrl('http://172.16.0.5:1234/v1')).toBe(true);
    expect(isLocalBaseUrl('http://172.31.255.255:1234/v1')).toBe(true);
    expect(isLocalBaseUrl('http://192.168.1.50:1234/v1')).toBe(true);
  });

  it('rejects IPv4 just outside the RFC1918 ranges', () => {
    expect(isLocalBaseUrl('http://172.15.0.1:1234/v1')).toBe(false);
    expect(isLocalBaseUrl('http://172.32.0.1:1234/v1')).toBe(false);
    expect(isLocalBaseUrl('http://11.0.0.1:1234/v1')).toBe(false);
    expect(isLocalBaseUrl('http://193.168.0.1:1234/v1')).toBe(false);
  });

  it('rejects remote hostnames and other IPv4', () => {
    expect(isLocalBaseUrl('https://api.example.com/v1')).toBe(false);
    expect(isLocalBaseUrl('http://8.8.8.8:1234/v1')).toBe(false);
  });

  it('rejects missing or malformed base URLs', () => {
    expect(isLocalBaseUrl(undefined)).toBe(false);
    expect(isLocalBaseUrl('')).toBe(false);
    expect(isLocalBaseUrl('not a url')).toBe(false);
  });
});
