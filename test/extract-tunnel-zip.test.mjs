import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { zipSync, strToU8 } from 'fflate';
import { extractTunnelZip } from '../scripts/extract-tunnel-zip.mjs';

const missing = () => { throw Object.assign(new Error('missing executable'), { code:'ENOENT' }); };
function fixture(t, entries) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cos-tunnel-test-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const zip = path.join(root,'asset.zip'), dest=path.join(root,'out');
  mkdirSync(dest); writeFileSync(zip,zipSync(entries)); return {root,zip,dest};
}
test('missing unzip uses installed fflate and preserves nested archive content', t => {
  const f=fixture(t,{'bundle/tunnel-client':strToU8('fixture tunnel'),'bundle/cloudflared':strToU8('fixture proxy')});
  extractTunnelZip(f.zip,f.dest,{platform:'linux',run:missing});
  assert.equal(readFileSync(path.join(f.dest,'bundle/tunnel-client'),'utf8'),'fixture tunnel');
  assert.equal(readFileSync(path.join(f.dest,'bundle/cloudflared'),'utf8'),'fixture proxy');
});
test('fallback refuses path traversal before writing files', t => {
  const f=fixture(t,{'../escaped':strToU8('bad')});
  assert.throws(()=>extractTunnelZip(f.zip,f.dest,{platform:'linux',run:missing}),/Unsafe/);
  assert.equal(existsSync(path.join(f.root,'escaped')),false);
});
test('real extractor failure is not retried through fallback', t => {
  const f=fixture(t,{'tunnel-client':strToU8('fixture')});
  assert.throws(()=>extractTunnelZip(f.zip,f.dest,{platform:'linux',run:()=>{throw new Error('bad archive')}}),/bad archive/);
  assert.equal(existsSync(path.join(f.dest,'tunnel-client')),false);
});
test('Windows native extractor remains the first choice',t=>{
  const f=fixture(t,{'tunnel-client.exe':strToU8('fixture')});let calls=[];
  extractTunnelZip(f.zip,f.dest,{platform:'win32',run:(...args)=>calls.push(args)});
  assert.equal(calls.length,1);assert.equal(calls[0][0],'tar.exe');
});
