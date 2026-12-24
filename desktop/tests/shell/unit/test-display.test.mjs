// The virtual display a test run uses (support/environment.mjs): a free one, or the number OPENDOC_TEST_DISPLAY names. And what keeps
// a test app away from the real desktop.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayArguments, electronEnvironment, virtualDisplayMarker } from '../support/environment.mjs';

test('without a number, xvfb-run looks for a free display', () => {
  assert.deepEqual(displayArguments({}), ['-a']);
  assert.deepEqual(displayArguments({ OPENDOC_TEST_DISPLAY: '' }), ['-a']);
});

test('OPENDOC_TEST_DISPLAY names the display', () => {
  assert.deepEqual(displayArguments({ OPENDOC_TEST_DISPLAY: '120' }), ['-n', '120']);
});

test('anything that is not a display number is refused', () => {
  for (const value of ['0', '-1', ':99', '12a', '1.5', ' 120', '-a']) assert.throws(() => displayArguments({ OPENDOC_TEST_DISPLAY: value }), /display number/, value);
});

test('a test app cannot reach the real desktop: no Wayland display, and no message bus to ask for a dialog or a notification', () => {
  const desktop = { [virtualDisplayMarker]: '1', DISPLAY: ':300', XDG_RUNTIME_DIR: '/run/user/1000' };
  for (const bus of [{}, { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' }]) {
    const env = electronEnvironment({}, { ...desktop, ...bus });
    assert.equal(env.DBUS_SESSION_BUS_ADDRESS, 'disabled:');
    assert.equal(env.DISPLAY, ':300');
  }
  assert.throws(() => electronEnvironment({}, { ...desktop, WAYLAND_DISPLAY: 'wayland-1' }), /virtual display/);
});
