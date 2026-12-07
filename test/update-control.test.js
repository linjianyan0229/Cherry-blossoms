const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createUpdateControl, atomicWrite, safeRead } = require('../src/update-control');
const { CURRENT_VERSION } = require('../src/releases');
const [major, minor, patch] = CURRENT_VERSION.split('.').map(Number);
const nextVersion = `${major}.${minor}.${patch + 1}`;
const afterNextVersion = `${major}.${minor}.${patch + 2}`;
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'onebot-update-control-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const now = 100000;
  atomicWrite(path.join(directory, 'status.json'), { heartbeat_at: new Date(now).toISOString(), phase: 'idle', secret: 'not-public' });
  return { directory, control: createUpdateControl({ directory, now: () => now }), now };
}
test('Updater is disabled without a shared state directory and exposes no internal fields', t => {
  assert.equal(createUpdateControl().get().connected, false);
  const { control } = fixture(t);
  assert.equal(control.get().connected, true);
  assert.equal(JSON.stringify(control.get()).includes('not-public'), false);
  assert.equal(control.get().settings.auto_update, false);
});
test('Update settings validate strict values, persist and do not accept arbitrary commands', t => {
  const { control, directory } = fixture(t);
  for (const value of [{ auto_update: true, interval_minutes: 1 }, { auto_update: 'true', interval_minutes: 60 }, { auto_update: true, interval_minutes: 60, command: 'anything' }]) assert.throws(() => control.saveSettings(value));
  control.saveSettings({ auto_update: true, interval_minutes: 15 });
  assert.equal(safeRead(path.join(directory, 'settings.json')).auto_update, true);
  assert.equal(createUpdateControl({ directory, now: () => 100000 }).get().settings.auto_update, true);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(directory, 'settings.json')).mode & 0o777, 0o600);
});
test('Only the detected newer version queues; concurrent requests fail closed', t => {
  const { control, directory } = fixture(t);
  const release = { version: nextVersion };
  for (const version of [CURRENT_VERSION, '0.0.0', afterNextVersion, `${nextVersion};shutdown`]) assert.throws(() => control.requestUpdate(version, release));
  assert.equal(control.requestUpdate(nextVersion, release).accepted, true);
  assert.throws(() => control.requestUpdate(nextVersion, release), { statusCode: 409 });
  assert.equal(safeRead(path.join(directory, 'request.json')).version, nextVersion);
});
test('Stale heartbeats block writes and shared release URLs are constrained', t => {
  const { control, directory, now } = fixture(t);
  control.saveRelease({ latest: { version: '0.0.2', tag: 'v0.0.2', url: 'javascript:alert(1)', notes: 'safe text' }, checked_at: new Date(now).toISOString() });
  assert.match(control.getRelease().latest.url, /^https:/);
  atomicWrite(path.join(directory, 'status.json'), { heartbeat_at: new Date(now - 46000).toISOString() });
  assert.equal(control.get().connected, false);
  assert.throws(() => control.saveSettings({ auto_update: true, interval_minutes: 60 }), { statusCode: 503 });
});
test('Unsafe state files are rejected without following symlinks', t => {
  const { directory } = fixture(t);
  fs.writeFileSync(path.join(directory, 'oversized.json'), 'x'.repeat(65537));
  assert.throws(() => safeRead(path.join(directory, 'oversized.json')));
  if (process.platform !== 'win32') { fs.symlinkSync('/etc/passwd', path.join(directory, 'link.json')); assert.throws(() => safeRead(path.join(directory, 'link.json'))); }
});
