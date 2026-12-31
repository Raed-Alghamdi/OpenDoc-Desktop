// The brief of New Document that was neither copied nor sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keepBrief, readBrief } from '../src/app/briefDraft';

test('the brief lasts as long as the tab, and each change is reported for the copy that the desktop app keeps', () => {
  const kept = new Map<string, string>(), seen: (string | undefined)[] = [];
  const sessionStorage = {
    getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); },
  };
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = [Object.getOwnPropertyDescriptor(scope, 'window'), Object.getOwnPropertyDescriptor(scope, 'sessionStorage')];
  const give = (name: string, value: unknown) => Object.defineProperty(scope, name, { value, configurable: true, writable: true });
  give('window', { opendocDesktop: { draftsChanged: async () => { seen.push(kept.get('opendoc:create-brief')); } } });
  give('sessionStorage', sessionStorage);
  try {
    assert.equal(readBrief(), '');
    keepBrief('Two pages');
    keepBrief('Two pages for the board');
    assert.equal(readBrief(), 'Two pages for the board');
    keepBrief('');
    assert.equal(readBrief(), '');
    assert.deepEqual(seen, ['Two pages', 'Two pages for the board', undefined]);
    // Where storage is switched off the dialog still works.
    give('sessionStorage', { getItem() { throw new Error('off'); }, setItem() { throw new Error('off'); }, removeItem() { throw new Error('off'); } });
    keepBrief('Kept by the dialog alone');
    assert.equal(readBrief(), '');
    // The browser edition has no app to tell.
    give('window', {});
    give('sessionStorage', sessionStorage);
    keepBrief('In a browser');
    assert.equal(readBrief(), 'In a browser');
  } finally {
    ['window', 'sessionStorage'].forEach((name, index) => { if (before[index]) Object.defineProperty(scope, name, before[index]); else delete scope[name]; });
  }
});
