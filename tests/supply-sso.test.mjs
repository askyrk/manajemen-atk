import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function portal(hostname = 'supply-mutiara.veropsa.com') {
  const jar = new Map(), writes = [], local = new Map();
  const document = {
    get cookie() { return [...jar].map(([k, v]) => k + '=' + v).join('; '); },
    set cookie(line) {
      writes.push(line);
      const [name, value] = line.split(';')[0].split('=');
      if (line.includes('Max-Age=0')) jar.delete(name);
      else jar.set(name, value);
    },
  };
  const context = vm.createContext({
    URL, document, location: { hostname },
    localStorage: { removeItem: key => local.delete(key) },
  });
  const adapter = readFileSync(new URL('../supply-sso.js', import.meta.url), 'utf8');
  vm.runInContext(adapter, context);
  const sso = vm.runInContext('supplySso', context);
  return { jar, local, writes, sso, auth: sso.options?.auth };
}

test('admin shares Account chunks and replaces long Unicode sessions without leftovers', () => {
  const { auth, jar, writes } = portal();
  assert.equal(auth.storageKey, 'veropsa-auth');
  const key = auth.storageKey;
  jar.set(key + '.n', '2');
  jar.set(key + '.0', encodeURIComponent('{"provider":'));
  jar.set(key + '.1', encodeURIComponent('"google"}'));
  assert.equal(auth.storage.getItem(key), '{"provider":"google"}');
  const data = 'a'.repeat(2999) + '👋 &%'.repeat(300);
  auth.storage.setItem(key, data);
  assert.equal(auth.storage.getItem(key), data);
  for (const value of jar.values()) assert.ok(value.length <= 3000);
  auth.storage.setItem(key, 'updated');
  assert.equal(jar.size, 2);
  for (const line of writes) assert.match(line, /Domain=\.veropsa\.com; Path=\/; SameSite=Lax; Secure/);
  jar.delete(key + '.0');
  assert.equal(auth.storage.getItem(key), null);
  jar.set(key + '.0', '%GG');
  assert.equal(auth.storage.getItem(key), null);
});

test('non-Veropsa hosts keep default Supabase storage', () => {
  for (const host of ['localhost', 'fakeveropsa.com', 'veropsa.com.example.org']) {
    assert.equal(portal(host).auth, undefined);
  }
});

test('logout clears session, orphan chunks and legacy storage', () => {
  const { sso, jar, local, writes } = portal();
  const legacy = 'sb-example-auth-token';
  for (const name of ['veropsa-auth', legacy, legacy + '-code-verifier', 'atk_theme']) local.set(name, '1');
  jar.set('veropsa-auth.3', 'orphan');
  jar.set('veropsa-auth-user.n', '1');
  jar.set('veropsa-auth-user.0', 'user');
  jar.set('other', 'keep');
  sso.clearSession('https://example.supabase.co');
  assert.deepEqual([...jar.keys()], ['other']);
  assert.deepEqual([...local.keys()], ['atk_theme']);
  assert.ok(writes.every(line => line.includes('Max-Age=0')));
});
