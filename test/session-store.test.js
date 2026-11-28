const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createSessionStore, sessionIdForToken, scheduleSessionExpiry, SESSION_DURATION_MS, REMEMBERED_SESSION_DURATION_MS } = require('../src/session-store');

function setup(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'onebot-session-store-'));
  const filePath = path.join(directory, 'private', 'sessions.json');
  const credentials = { username: `administrator-${crypto.randomBytes(8).toString('hex')}`, password: crypto.randomBytes(24).toString('hex') };
  let current = 1_790_000_000_000;
  const now = () => current;
  t.after(() => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return {
    directory, filePath, credentials,
    create: (options = {}) => createSessionStore({ filePath, ...credentials, now, ...options }),
    advance: duration => { current += duration; },
    read: () => JSON.parse(fs.readFileSync(filePath, 'utf8')),
  };
}

test('Only the explicit boolean remember choice creates a 30-day persistent session', t => {
  const fixture = setup(t);
  const store = fixture.create();
  for (const remember of [undefined, false, null, 'true', 1, {}]) {
    const issued = store.create(remember);
    assert.equal(issued.durationMs, SESSION_DURATION_MS);
    assert.equal(issued.session.remembered, false);
    assert.equal(store.get(sessionIdForToken(issued.token)), issued.session);
  }
  assert.equal(fs.existsSync(fixture.filePath), false, 'Default short sessions must stay in memory.');
  const saved = store.create(true);
  assert.equal(saved.durationMs, REMEMBERED_SESSION_DURATION_MS);
  assert.equal(saved.session.remembered, true);
  assert.deepEqual(fixture.read().sessions, [{ id: saved.session.id, expiresAt: saved.session.expiresAt }]);
});

test('Saved sessions reload from token hashes without storing tokens or administrator credentials', t => {
  const fixture = setup(t);
  const store = fixture.create();
  const temporary = store.create();
  const saved = store.create(true);
  const content = fs.readFileSync(fixture.filePath, 'utf8');
  for (const secret of [saved.token, temporary.token, ...Object.values(fixture.credentials)]) {
    assert.equal(content.includes(secret), false, 'The file must not contain reusable tokens or plaintext credentials.');
  }
  const reloaded = fixture.create();
  assert.deepEqual(reloaded.get(sessionIdForToken(saved.token)), saved.session);
  assert.equal(reloaded.get(sessionIdForToken(temporary.token)), undefined);
  assert.equal(reloaded.get(sessionIdForToken(saved.session.id)), undefined, 'A persisted hash must not work as a bearer cookie.');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(fixture.filePath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(fixture.filePath)).mode & 0o777, 0o700);
  }
});

test('Revocation is persisted before a subsequent restart can restore the saved login', t => {
  const fixture = setup(t);
  const store = fixture.create();
  const first = store.create(true);
  const second = store.create(true);
  assert.equal(store.delete(first.session.id), true);
  assert.equal(store.get(first.session.id), undefined);
  const reloaded = fixture.create();
  assert.equal(reloaded.get(first.session.id), undefined);
  assert.deepEqual(reloaded.get(second.session.id), second.session);
  assert.deepEqual(fixture.read().sessions, [{ id: second.session.id, expiresAt: second.session.expiresAt }]);
});

test('A failed revocation stays pending and retries cannot report success until it is saved', t => {
  const fixture = setup(t);
  const store = fixture.create();
  const saved = store.create(true);
  const directory = path.dirname(fixture.filePath);
  const backup = path.join(fixture.directory, 'backup');
  fs.renameSync(directory, backup);
  fs.writeFileSync(directory, 'temporarily unavailable directory');
  assert.throws(() => store.delete(saved.session.id), error => error.statusCode === 503);
  assert.equal(store.get(saved.session.id), undefined, 'A persistence error must not leave the token valid in memory.');
  assert.throws(() => store.delete(saved.session.id), error => error.statusCode === 503);
  assert.throws(() => store.delete(''), error => error.statusCode === 503, 'A cleared cookie must not hide an outstanding durable revocation.');
  assert.throws(() => store.flush(), error => error.statusCode === 503);
  fs.unlinkSync(directory);
  fs.renameSync(backup, directory);
  assert.equal(store.delete(saved.session.id), false);
  assert.deepEqual(fixture.read().sessions, []);
  assert.equal(fixture.create().get(saved.session.id), undefined);
});

test('Changing either administrator credential permanently invalidates saved sessions', t => {
  for (const key of ['username', 'password']) {
    const fixture = setup(t);
    const saved = fixture.create().create(true);
    const changed = fixture.create({ [key]: `${fixture.credentials[key]}-changed` });
    assert.equal(changed.get(saved.session.id), undefined);
    assert.deepEqual(fixture.read().sessions, []);
    assert.equal(fixture.create().get(saved.session.id), undefined, 'Reverting credentials must not resurrect revoked saved logins.');
  }
});

test('Expired or malformed saved session entries are discarded and removed from disk', t => {
  const fixture = setup(t);
  const saved = fixture.create().create(true);
  const contents = fixture.read();
  contents.sessions.push(null, { id: 'invalid', expiresAt: saved.session.expiresAt }, { id: 'a'.repeat(64), expiresAt: 'future' });
  fs.writeFileSync(fixture.filePath, JSON.stringify(contents));
  assert.equal([...fixture.create()].length, 1);
  fixture.advance(REMEMBERED_SESSION_DURATION_MS);
  assert.equal(fixture.create().get(saved.session.id), undefined);
  assert.deepEqual(fixture.read().sessions, []);
});

test('Invalid store data never authenticates and failed persistence never issues a saved login', t => {
  const fixture = setup(t);
  fs.mkdirSync(path.dirname(fixture.filePath));
  fs.writeFileSync(fixture.filePath, '{');
  assert.equal([...fixture.create()].length, 0);
  fs.writeFileSync(fixture.filePath, JSON.stringify({ version: 1, sessions: [{ id: 'a'.repeat(64), expiresAt: Date.now() + 10000 }] }));
  assert.equal([...fixture.create()].length, 0);

  const blocked = path.join(fixture.directory, 'blocked');
  const store = fixture.create({ filePath: path.join(blocked, 'sessions.json') });
  fs.writeFileSync(blocked, 'not a directory');
  assert.throws(() => store.create(true), error => error.statusCode === 503);
  assert.equal([...store].length, 0);
  assert.equal(store.create().durationMs, SESSION_DURATION_MS, 'A persistence failure must not break ordinary memory sessions.');
});

test('A 30-day WebSocket session expiry is scheduled in safe timer segments and can be cancelled', () => {
  let current = 0;
  let expired = 0;
  const timers = [];
  const cancelled = [];
  const options = {
    now: () => current,
    schedule(callback, delay) {
      const timer = { callback, delay, unref() {} };
      timers.push(timer);
      return timer;
    },
    cancel: timer => cancelled.push(timer),
  };
  const stop = scheduleSessionExpiry(REMEMBERED_SESSION_DURATION_MS, () => { expired += 1; }, options);
  assert.equal(timers[0].delay, 2 ** 31 - 1);
  current += timers[0].delay;
  timers[0].callback();
  assert.equal(expired, 0);
  assert.equal(timers[1].delay, REMEMBERED_SESSION_DURATION_MS - current);
  current += timers[1].delay;
  timers[1].callback();
  assert.equal(expired, 1);
  stop();
  assert.deepEqual(cancelled, [timers[1]]);

  const stopBeforeExpiry = scheduleSessionExpiry(current + 5000, () => { expired += 1; }, options);
  const last = timers.at(-1);
  stopBeforeExpiry();
  current += 5000;
  last.callback();
  assert.equal(expired, 1);
});

test('Malformed session cookie values do not create session identifiers', () => {
  for (const token of ['', undefined, null, {}, 'a'.repeat(63), 'g'.repeat(64)]) {
    assert.equal(sessionIdForToken(token), '');
  }
});

test('A session expiring during WebSocket setup waits until the socket can be registered', () => {
  let expired = false;
  let scheduled;
  scheduleSessionExpiry(100, () => { expired = true; }, {
    now: () => 100,
    schedule(callback, delay) {
      scheduled = { callback, delay };
      return scheduled;
    },
    cancel() {},
  });
  assert.equal(expired, false);
  assert.equal(scheduled.delay, 0);
  scheduled.callback();
  assert.equal(expired, true);
});
