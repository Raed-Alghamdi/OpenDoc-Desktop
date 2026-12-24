// The rpm's posttrans script (resources/rpm-posttrans.sh). rpm updates in this order: the new package's install script, then the
// old package's removal script, which drops the `opendoc-desktop` link, then the new package's posttrans.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { builderConfig, desktop } from './builder-support.mjs';

const script = path.join(desktop, 'resources', 'rpm-posttrans.sh');

test('the rpm carries the posttrans script, which needs nothing filled in', () => {
  assert.ok(builderConfig().rpm.fpm.includes('--rpm-posttrans=resources/rpm-posttrans.sh'));
  assert.doesNotMatch(readFileSync(script, 'utf8'), /\$\{|<%|%/, 'neither electron-builder nor fpm nor rpm has anything to replace in it');
});

test('after the old package took the link away, posttrans makes it again, with or without update-alternatives', { skip: process.platform === 'win32' }, () => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'opendoc-rpm-'));
  try {
    const log = path.join(scratch, 'calls');
    // Stand-ins that write down how they were called; nothing outside the scratch folder is touched.
    const stand = (name, exit = 0) => { writeFileSync(path.join(scratch, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\nexit ${exit}\n`); chmodSync(path.join(scratch, name), 0o755); };
    const calls = () => {
      rmSync(log, { force: true });
      const run = spawnSync('/bin/sh', [script], { encoding: 'utf8', env: { PATH: scratch } });
      assert.equal(run.status, 0, run.stderr);
      return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    };
    const [link, program] = ['/usr/bin/opendoc-desktop', '/opt/opendoc-desktop/opendoc-desktop'];
    stand('ln');
    assert.deepEqual(calls(), [`ln -sf ${program} ${link}`]);
    stand('update-alternatives');
    assert.deepEqual(calls(), [`update-alternatives --install ${link} opendoc-desktop ${program} 100`]);
    stand('update-alternatives', 1);
    assert.deepEqual(calls(), [`update-alternatives --install ${link} opendoc-desktop ${program} 100`, `ln -sf ${program} ${link}`]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
