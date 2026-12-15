import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { expect, it, vi } from 'vitest';

const source = readFileSync('extension/background.js', 'utf8');
const code = source.slice(source.indexOf('async function discoverNow(force)'), source.indexOf('/** Forgets that the app was ever confirmed'));

function fixture(ownPort: number | null | undefined, cachedPort = 8765, fail = false) {
  const hello = vi.fn(async (_port: number) => fail ? null : ({ compatible: true, bridge: 15, version: '2.1.60', paired: true }));
  const persist = vi.fn(async () => {});
  const call = vi.fn(async () => ownPort);
  const context = vm.createContext({ hello, persist, load: async () => {}, latchAppDisconnect: async () => {}, PORTS: [8765, 8766], BRIDGE_PROTOCOL: 15,
    port: cachedPort, token: 'test-only-cached-credential', portCheckedAt: Date.now(), PORT_TRUST_MS: 10000,
    portCompatible: true, appVersion: '2.1.60', appProtocol: 15,
    ...(ownPort === undefined ? {} : { __cosBrowserWorker: { call } }) });
  const discover = vm.runInContext(`${code}\ndiscoverNow`, context);
  return { discover, context, hello, persist, call };
}

it('uses the exact integrated native port and never carries an old instance credential across it', async () => {
  const f = fixture(53196);
  expect(await f.discover(false)).toMatchObject({ port: 53196 });
  expect(f.call).toHaveBeenCalledWith('cos.bridgePort', []);
  expect(f.hello.mock.calls).toEqual([[53196]]);
  expect(f.context.token).toBeNull();
});

it('does not fall back to another app while the native listener is starting', async () => {
  const f = fixture(null);
  expect(await f.discover(false)).toBeNull();
  expect(f.hello).not.toHaveBeenCalled();
});

it('does not fall back when the exact integrated port refuses the request', async () => {
  const f = fixture(53196, 8765, true);
  expect(await f.discover(true)).toBeNull();
  expect(f.hello.mock.calls).toEqual([[53196]]);
});

it('leaves normal Chrome discovery unchanged', async () => {
  const f = fixture(undefined);
  expect(await f.discover(true)).toMatchObject({ port: 8765 });
  expect(f.call).not.toHaveBeenCalled();
  expect(f.hello.mock.calls).toEqual([[8765]]);
  expect(f.context.token).toBe('test-only-cached-credential');
});
