import test from 'node:test';
import assert from 'node:assert/strict';
import { inAppWords } from '../src/cli/app-help';
import { usageFor } from '../src/cli/main';

test('run by the desktop app, help names a command that exists there and keeps its columns', () => {
  const help = inAppWords(usageFor('normal'), 'opendoc');
  assert.doesNotMatch(help, /npx/);
  assert.match(help, /^ {2}opendoc init \[folder\]$/m);
  // Every description stays where the original has it.
  const columns = (text: string) => [...text.matchAll(/^ {2}(?:npx )?(opendoc .*?\S {2,})(?=\S)/gm)].map(match => match[0].length);
  assert.deepEqual(columns(help), columns(usageFor('normal')));
  assert.ok(columns(help).length > 15);
});

test('run from npm, nothing is changed', () => {
  assert.equal(inAppWords(usageFor('normal'), 'npx opendoc'), usageFor('normal'));
});
