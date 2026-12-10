import { describe, expect, it } from 'vitest';
import html from '../index.html?raw';
import { deploymentConfig } from '../vercel.mjs';

type Header = { key: string; value: string };
type DeployConfig = {
  rewrites: { source: string; destination: string }[];
  headers: { source: string; headers: Header[] }[];
};

function headers(config: DeployConfig): Header[] {
  return config.headers.flatMap((group) => group.headers);
}

function policy(config: DeployConfig): string {
  const found = headers(config).find((header) => header.key === 'Content-Security-Policy');
  if (!found) throw new Error('Content-Security-Policy is missing');
  return found.value;
}

function directive(value: string, name: string): string {
  return value.split(';').map((part) => part.trim()).find((part) => part === name || part.startsWith(`${name} `)) ?? '';
}

describe('admin browser security headers', () => {
  const config = deploymentConfig({ VERCEL_GIT_COMMIT_REF: 'main' });
  const value = policy(config);
  const sent = headers(config);

  it('keeps the admin API on the same deployment origin', () => {
    expect(config.rewrites.map((rule) => rule.source)).toEqual(['/auth/:path*', '/admin/:path*', '/(.*)']);
    expect(config.rewrites[0]?.destination).toBe('https://motorcycle-delivery-production.up.railway.app/auth/:path*');
    expect(config.rewrites[1]?.destination).toBe('https://motorcycle-delivery-production.up.railway.app/admin/:path*');
    expect(config.rewrites[2]?.destination).toBe('/index.html');
  });

  it('uses only the Railway development API and refuses to fall back to production', () => {
    const env = { VERCEL_GIT_COMMIT_REF: 'development' };
    const backend = 'https://railway-development.example.test';
    const config = deploymentConfig({ ...env, RIDERS_DEVELOPMENT_BACKEND_ORIGIN: backend });
    expect(config.rewrites.map((rule) => rule.destination)).toEqual([
      `${backend}/auth/:path*`, `${backend}/admin/:path*`, '/index.html',
    ]);
    expect(directive(policy(config), 'connect-src')).toBe(`connect-src 'self' ${backend}`);
    expect(() => deploymentConfig(env)).toThrow();
    expect(() => deploymentConfig({ ...env, RIDERS_DEVELOPMENT_BACKEND_ORIGIN: 'https://motorcycle-delivery-production.up.railway.app' })).toThrow();
  });

  it('enforces one policy without script exceptions', () => {
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
    expect(sent.filter((header) => header.key === 'Content-Security-Policy')).toHaveLength(1);
    expect(sent.some((header) => header.key === 'Content-Security-Policy-Report-Only')).toBe(false);
    expect(directive(value, 'default-src')).toBe("default-src 'self'");
    expect(directive(value, 'script-src')).toBe("script-src 'self'");
    expect(value).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(value).not.toMatch(/script-src[^;]*unsafe-eval/);
    expect(value).not.toContain('https://maps.googleapis.com');
    expect(value).not.toContain('https://fonts.googleapis.com');
    expect(value).not.toContain('https://fonts.gstatic.com');
    expect(value).not.toContain('firebase');
    expect(value).not.toContain('*');
  });

  it('allows only the admin resource exceptions that the screens use', () => {
    expect(directive(value, 'style-src')).toBe("style-src 'self'");
    expect(directive(value, 'style-src-attr')).toBe("style-src-attr 'unsafe-inline'");
    expect(directive(value, 'font-src')).toBe("font-src 'self'");
    expect(directive(value, 'img-src')).toBe("img-src 'self' blob:");
    expect(directive(value, 'connect-src')).toBe("connect-src 'self' https://motorcycle-delivery-production.up.railway.app");
    expect(directive(value, 'worker-src')).toBe("worker-src 'none'");
    expect(directive(value, 'frame-src')).toBe("frame-src 'none'");
    expect(directive(value, 'frame-ancestors')).toBe("frame-ancestors 'none'");
    expect(directive(value, 'object-src')).toBe("object-src 'none'");
    expect(directive(value, 'base-uri')).toBe("base-uri 'self'");
    expect(directive(value, 'form-action')).toBe("form-action 'self'");
  });

  it('sends the remaining browser protections', () => {
    expect(sent.find((header) => header.key === 'X-Content-Type-Options')?.value).toBe('nosniff');
    expect(sent.find((header) => header.key === 'X-Frame-Options')?.value).toBe('DENY');
    expect(sent.find((header) => header.key === 'Referrer-Policy')?.value).toBe('strict-origin-when-cross-origin');
    expect(sent.find((header) => header.key === 'Permissions-Policy')?.value).toBe(
      'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()',
    );
    expect(sent.find((header) => header.key === 'Strict-Transport-Security')?.value).toBe('max-age=31536000; includeSubDomains');
  });
});
