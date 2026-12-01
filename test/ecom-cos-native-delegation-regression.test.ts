import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Keep the standalone Node fixtures usable by controller hosts that do not
// install the Electron development dependencies, and include them in the
// normal cross-platform CI and fail-first checks.
describe('native delegation regression', () => {
  for (const file of [
    'ecom-cos-native-delegation.node.test.mjs',
    'ecom-cos-native-delegation-return.node.test.mjs'
  ]) {
    it(`passes the standalone fixture suite: ${file}`, () => {
      const fixture = fileURLToPath(new URL(file, import.meta.url));
      const output = execFileSync(process.execPath, ['--test', fixture], {
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true
      });
      expect(output).toMatch(/# fail 0\b/);
      expect(output).toMatch(/# pass [1-9]\d*\b/);
    }, 30_000);
  }
});
