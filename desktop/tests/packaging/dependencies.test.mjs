// What the three packages require. Electron links libraries that a minimal system does not have: without them the package installs and
// the app does not start, which no test on a desktop or a build runner shows. And the in-app update runs through pkexec.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builderConfig } from './builder-support.mjs';

const config = builderConfig();
const required = {
  deb: ['libasound2t64 | libasound2', 'libgbm1', 'pkexec | policykit-1', 'openssl'],
  rpm: ['libasound.so.2()(64bit)', 'libgbm.so.1()(64bit)', 'libexpat.so.1()(64bit)', '/usr/bin/pkexec', 'openssl'],
  pacman: ['alsa-lib', 'mesa', 'polkit', 'openssl'],
};

test('each package requires the libraries the app needs to start, and pkexec for its updates', () => {
  for (const [target, names] of Object.entries(required)) {
    for (const name of names) assert.ok(config[target].depends.includes(name), `${target} does not depend on ${name}`);
  }
});

test('the rpm owns its folder in /opt, so removing it leaves no empty folders behind', () => {
  assert.ok(config.rpm.fpm.includes('--directories=/opt/opendoc-desktop'));
});

test('the rpm is written in format 4, also by rpm 6, whose own format older systems read only with limits', () => {
  assert.ok(config.rpm.fpm.includes('--rpm-rpmbuild-define=_rpmformat 4'), 'as one string: fpm takes it as one argument');
});
