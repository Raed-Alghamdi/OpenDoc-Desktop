// The text of the open editor that neither the draft nor the document has.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keepText, readKeptText } from '../src/app/keptCorrection';

test('refused text lasts as long as the tab, and only a change of it is reported for the copy that the desktop app keeps', () => {
  const kept = new Map<string, string>(), name = 'opendoc:kept-text:report@5';
  let told = 0;
  const sessionStorage = {
    getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); },
  };
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = [Object.getOwnPropertyDescriptor(scope, 'window'), Object.getOwnPropertyDescriptor(scope, 'sessionStorage')];
  const give = (name: string, value: unknown) => Object.defineProperty(scope, name, { value, configurable: true, writable: true });
  give('window', { opendocDesktop: { draftsChanged: async () => { told++; } } });
  give('sessionStorage', sessionStorage);
  try {
    // Asked at each step of an editor whose words the draft has.
    keepText('report@5');
    assert.equal(told, 0);
    const record = { targetId: 'title:children', text: 'Half a word', baseline: { hash: 'a', revision: 1, text: 'A title' } };
    keepText('report@5', record);
    keepText('report@5', { ...record });
    assert.equal(told, 1);
    assert.deepEqual(readKeptText('report@5'), record);
    assert.equal(readKeptText('report@7'), null);
    keepText('report@5', { ...record, text: 'Half a word more' });
    assert.equal(told, 2);
    keepText('report@5');
    assert.equal(kept.has(name), false);
    assert.equal(told, 3);
    kept.set(name, '{"targetId":');
    assert.equal(readKeptText('report@5'), null);
    // Where storage is switched off the editor still works, and there is nothing new to copy.
    give('sessionStorage', { getItem() { throw new Error('off'); }, setItem() { throw new Error('off'); }, removeItem() { throw new Error('off'); } });
    keepText('report@5', record);
    assert.equal(readKeptText('report@5'), null);
    assert.equal(told, 3);
    // The browser edition has no app to tell.
    give('window', {});
    give('sessionStorage', sessionStorage);
    keepText('report@5', record);
    assert.deepEqual(readKeptText('report@5'), record);
  } finally {
    ['window', 'sessionStorage'].forEach((name, index) => { if (before[index]) Object.defineProperty(scope, name, before[index]); else delete scope[name]; });
  }
});
