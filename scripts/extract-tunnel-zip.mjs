import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';

// Called only after the pinned archive checksum was verified, in a fresh staging directory.
export function extractTunnelZip(zipPath, outDir, { platform = process.platform, run = execFileSync } = {}) {
  try {
    if (platform === 'win32') run('tar.exe', ['-xf', zipPath, '-C', outDir], { stdio: 'inherit' });
    else run('unzip', ['-q', '-o', zipPath, '-d', outDir], { stdio: 'inherit' });
    return;
  } catch (error) {
    // A real extraction error must fail; only an absent executable permits fallback.
    if (error?.code !== 'ENOENT') throw error;
  }

  const seen = new Set();
  let total = 0;
  const files = unzipSync(readFileSync(zipPath), { filter(entry) {
    const name = entry.name;
    const directory = name.endsWith('/');
    const parts = (directory ? name.slice(0, -1) : name).split('/');
    if (!parts.length || parts.some(p => !p || p === '.' || p === '..' || /[\\:\u0000]/.test(p)))
      throw new Error('Unsafe tunnel archive path');
    const key = parts.join('/').toLowerCase();
    if (seen.has(key) || seen.size >= 256) throw new Error('Duplicate or excessive tunnel archive entries');
    seen.add(key);
    total += entry.originalSize;
    if (total > 256 * 1024 * 1024) throw new Error('Tunnel archive exceeds extraction limit');
    return !directory;
  }});
  for (const [name, bytes] of Object.entries(files)) {
    const dest = path.resolve(outDir, ...name.split('/'));
    const relative = path.relative(path.resolve(outDir), dest);
    if (!relative || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
      throw new Error('Unsafe tunnel archive destination');
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, bytes, { flag: 'wx' });
  }
}
