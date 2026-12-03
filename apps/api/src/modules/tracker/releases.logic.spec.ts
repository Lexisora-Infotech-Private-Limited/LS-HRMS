import { describe, expect, it } from 'vitest';
import { isLoopbackUrl, releaseServerUrl } from './releases.logic';

describe('tracker release server address', () => {
  it('reports the server the installer was built for, normalised', () => {
    expect(releaseServerUrl('http://hrms.example.com')).toBe('http://hrms.example.com');
    expect(releaseServerUrl('https://hrms.example.com/')).toBe('https://hrms.example.com');
    expect(releaseServerUrl('http://10.0.0.5:4000/api/v1')).toBe('http://10.0.0.5:4000');
  });

  it('never reports a loopback address (it only means "this PC")', () => {
    for (const u of ['http://localhost:4000', 'http://127.0.0.1', 'http://[::1]:4000', 'http://0.0.0.0', 'http://app.localhost']) {
      expect(isLoopbackUrl(u)).toBe(true);
      expect(releaseServerUrl(u)).toBeNull();
    }
  });

  it('is null when the manifest has none or garbage', () => {
    expect(releaseServerUrl(undefined)).toBeNull();
    expect(releaseServerUrl(null)).toBeNull();
    expect(releaseServerUrl('not a url')).toBeNull();
    expect(releaseServerUrl('ftp://hrms.example.com')).toBeNull();
  });
});
