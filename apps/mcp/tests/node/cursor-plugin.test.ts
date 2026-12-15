/**
 * Cursor Marketplace plugin checks: the single-plugin layout must carry the
 * manifest, MCP configuration, skills and solid-plate logo assets Cursor
 * expects. These are the repository-local equivalent of the Cursor template
 * validator for this single-plugin layout.
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(process.cwd());
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CURSOR_INSTALL_URL =
  'https://cursor.com/install-mcp?name=paxaver&config=eyJ1cmwiOiJodHRwczovL21jcC5wYXhhdmVyLmNvbS9tY3AifQ%3D%3D';

function json(path: string): unknown {
  return JSON.parse(readFileSync(resolve(ROOT, path), 'utf8'));
}

function pngGeometry(path: string): { width: number; height: number; colorType: number } {
  const raw = readFileSync(path);
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  expect(
    PNG_SIG.every((b, i) => bytes[i] === b),
    `${path} is not a PNG`,
  ).toBe(true);
  expect(new TextDecoder().decode(bytes.subarray(12, 16))).toBe('IHDR');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20), colorType: view.getUint8(25) };
}

function frontmatter(path: string): string {
  const text = readFileSync(path, 'utf8');
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  expect(match, `${path} has no YAML frontmatter`).toBeTruthy();
  return match?.[1] ?? '';
}

const manifest = json('.cursor-plugin/plugin.json') as {
  name: string;
  displayName: string;
  version: string;
  description: string;
  author: { name?: string; url?: string };
  license: string;
  keywords: unknown;
  logo: string;
  mcpServers: string;
  skills: string;
};
const packageManifest = json('package.json') as { version: string };
const serverManifest = json('server.json') as { description: string };

describe('Cursor Marketplace plugin', () => {
  it('has the required manifest identity and metadata', () => {
    expect(manifest.name).toMatch(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/);
    expect(manifest.name).toBe('paxaver');
    expect(manifest.displayName).toBe('Paxaver');
    expect(manifest.version).toBe(packageManifest.version);
    expect(manifest.description).toBe(serverManifest.description);
    expect(manifest.author.name).toBe('Smartoire');
    expect(manifest.license).toBe('Apache-2.0');
    expect(Array.isArray(manifest.keywords)).toBe(true);
    expect((manifest.keywords as unknown[]).length).toBeGreaterThan(0);
  });

  it('references the root MCP configuration and skills directory', () => {
    expect(manifest.mcpServers).toBe('./mcp.json');
    expect(manifest.skills).toBe('./skills/');
    expect(existsSync(resolve(ROOT, 'mcp.json'))).toBe(true);
    expect(existsSync(resolve(ROOT, 'skills'))).toBe(true);
  });

  it('uses the same OAuth remote server as .mcp.json with no keys or headers', () => {
    const rootConfig = json('mcp.json') as {
      mcpServers: { paxaver: Record<string, unknown> };
    };
    const dotfileConfig = json('.mcp.json') as {
      mcpServers: { paxaver: Record<string, unknown> };
    };
    expect(rootConfig).toEqual(dotfileConfig);
    expect(rootConfig.mcpServers.paxaver).toEqual({
      type: 'http',
      url: 'https://mcp.paxaver.com/mcp',
    });
    expect(rootConfig.mcpServers.paxaver.headers).toBeUndefined();
    expect(rootConfig.mcpServers.paxaver.auth).toBeUndefined();
  });

  it('includes the three Paxaver skills with Cursor frontmatter', () => {
    for (const skill of ['paxaver-parent', 'paxaver-child', 'paxaver-school']) {
      const path = resolve(ROOT, 'skills', skill, 'SKILL.md');
      expect(existsSync(path), `${skill}/SKILL.md`).toBe(true);
      const metadata = frontmatter(path);
      expect(metadata).toMatch(new RegExp(`^name: ${skill}$`, 'm'));
      expect(metadata).toMatch(/^description: \S/m);
    }
  });

  it('points at the committed solid-plate SVG logo', () => {
    expect(manifest.logo).toBe('assets/cursor-logo.svg');
    const path = resolve(ROOT, manifest.logo);
    expect(existsSync(path)).toBe(true);
    const svg = readFileSync(path, 'utf8');
    expect(svg).toContain('<svg');
    expect(svg).toContain('viewBox="0 0 512 512"');
    expect(svg).toMatch(/<rect[^>]*fill="#ffffff"[^>]*\/>/);
    expect(svg).toContain('data:image/png;base64,');
  });

  it('ships a square opaque PNG logo of at least 512 px', () => {
    const path = resolve(ROOT, 'assets/cursor-logo.png');
    expect(existsSync(path)).toBe(true);
    const { width, height, colorType } = pngGeometry(path);
    expect(width).toBe(height);
    expect(width).toBeGreaterThanOrEqual(512);
    expect(colorType).toBe(2);
  });

  it('README links the Add to Cursor button to the hosted MCP install', () => {
    const installUrl = new URL(CURSOR_INSTALL_URL);
    expect(installUrl.searchParams.get('name')).toBe('paxaver');
    const encodedConfig = installUrl.searchParams.get('config') ?? '';
    const config = JSON.parse(Buffer.from(encodedConfig, 'base64').toString('utf8')) as Record<string, unknown>;
    expect(config).toEqual({ url: 'https://mcp.paxaver.com/mcp' });

    const readme = readFileSync(resolve(ROOT, 'README.md'), 'utf8');
    expect(readme).toContain('https://cursor.com/deeplink/mcp-install-dark.svg');
    expect(readme).toContain(CURSOR_INSTALL_URL);
  });
});
