import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function normalizeBackendUrls(raw) {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return { apiBase: '', wsUrl: '' };
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid MOTO_BACKEND_URL: "${raw}"`);
  }
  if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
    const httpProto = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    return {
      apiBase: `${httpProto}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, ''),
      wsUrl: `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, ''),
    };
  }
  const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return {
    apiBase: `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, ''),
    wsUrl: `${wsProto}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, ''),
  };
}

export function buildPagesDist(targetDir = distDir, backendUrl = process.env.MOTO_BACKEND_URL || '') {
  const netCfg = normalizeBackendUrls(backendUrl);
  fs.rmSync(targetDir, { recursive: true, force: true });
  // Browser bundle ONLY — never publish server.js or server/ to Cloudflare Pages!
  copyDir(path.join(rootDir, 'public'), targetDir);
  copyDir(path.join(rootDir, 'shared'), path.join(targetDir, 'shared'));
  fs.writeFileSync(
    path.join(targetDir, 'net-config.js'),
    `window.MOTO_NET = ${JSON.stringify(netCfg, null, 2)};\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(targetDir, '_headers'),
    [
      '/*',
      '  X-Content-Type-Options: nosniff',
      '  Referrer-Policy: strict-origin-when-cross-origin',
      '/net-config.js',
      '  Cache-Control: no-store',
      '/assets/*',
      '  Cache-Control: public, max-age=86400',
      '/assets/audio/*',
      '  Cache-Control: public, max-age=86400',
      '',
    ].join('\n'),
    'utf8'
  );
  return targetDir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const out = buildPagesDist();
  const mode = process.env.MOTO_BACKEND_URL
    ? process.env.MOTO_BACKEND_URL
    : 'unconfigured (Online shows unavailable until MOTO_BACKEND_URL is set on Pages build)';
  console.log(`Built static Moto bundle at ${out} [backend: ${mode}]`);
}
