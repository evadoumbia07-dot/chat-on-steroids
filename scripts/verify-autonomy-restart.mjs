/** Run production recovery code in two distinct real Electron processes, using one isolated disk profile. */
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import electron from 'electron';
const root = path.resolve('outputs/autonomy-restart', randomUUID());
await fs.mkdir(root, { recursive: true });
const fixture = path.join(root, 'fixture.cjs');
await build({ entryPoints: ['scripts/fixtures/autonomy-restart.ts'], bundle: true, platform: 'node', format: 'cjs', packages: 'external', outfile: fixture });
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key];
for (const phase of ['prepare', 'resume']) {
  const child = spawn(electron, [fixture, root, phase], { windowsHide: true, stdio: 'inherit', env });
  const code = await new Promise(resolve => {
    const timeout = setTimeout(() => { child.kill(); resolve(124); }, 90_000);
    child.once('error', () => { clearTimeout(timeout); resolve(1); });
    child.once('exit', code => { clearTimeout(timeout); resolve(code ?? 1); });
  });
  if (code !== 0) { console.error(`AUTONOMY_RESTART_${phase.toUpperCase()}_FAILED: ${code}`); process.exit(code); }
}
console.log(`AUTONOMY_RESTART_PASS ${path.join(root, 'report.json')}`);
