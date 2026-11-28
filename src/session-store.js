const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SESSION_DURATION_MS = 12 * 60 * 60 * 1000;
const REMEMBERED_SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
const HASH_PATTERN = /^[a-f0-9]{64}$/;

function sessionIdForToken(token) {
  if (typeof token !== 'string' || !HASH_PATTERN.test(token)) return '';
  return crypto.createHash('sha256').update(token).digest('hex');
}

function createSessionStore({ filePath, username, password, now = Date.now }) {
  const sessions = new Map();
  let credentialSalt = crypto.randomBytes(16).toString('hex');
  const credentialDigest = salt => crypto.scryptSync(JSON.stringify([username, password]), salt, 32).toString('hex');
  let credentialsHash;
  let dirty = false;

  function persist() {
    const directory = path.dirname(filePath);
    const temporary = path.join(directory, `.sessions-${process.pid}-${crypto.randomBytes(8).toString('hex')}.tmp`);
    let descriptor;
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      credentialsHash ||= credentialDigest(credentialSalt);
      const saved = [...sessions.values()]
        .filter(session => session.remembered && session.expiresAt > now())
        .map(session => ({ id: session.id, expiresAt: session.expiresAt }));
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(descriptor, JSON.stringify({ version: 1, credentialSalt, credentialsHash, sessions: saved }), 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      fs.renameSync(temporary, filePath);
      fs.chmodSync(filePath, 0o600);
      dirty = false;
    } catch {
      throw Object.assign(new Error('Could not persist the saved login session.'), { statusCode: 503 });
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
      try { fs.unlinkSync(temporary); } catch { /* A completed rename leaves no temporary file. */ }
    }
  }

  let saved;
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Session store must be a regular file.');
    fs.chmodSync(filePath, 0o600);
    try { saved = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (saved !== undefined) {
    const valid = saved?.version === 1 && /^[a-f0-9]{32}$/.test(saved.credentialSalt)
      && HASH_PATTERN.test(saved.credentialsHash) && Array.isArray(saved.sessions);
    if (valid) {
      credentialSalt = saved.credentialSalt;
      credentialsHash = credentialDigest(credentialSalt);
      if (crypto.timingSafeEqual(Buffer.from(credentialsHash, 'hex'), Buffer.from(saved.credentialsHash, 'hex'))) {
        for (const item of saved.sessions) {
          if (HASH_PATTERN.test(item?.id) && Number.isSafeInteger(item.expiresAt)
            && item.expiresAt > now() && item.expiresAt <= now() + REMEMBERED_SESSION_DURATION_MS) {
            sessions.set(item.id, { id: item.id, expiresAt: item.expiresAt, remembered: true });
          }
        }
      }
    }
    // Rewrite mismatched credentials and expired entries so old tokens cannot
    // become valid again after a later configuration change or clock update.
    persist();
  }

  function create(remember = false) {
    const token = crypto.randomBytes(32).toString('hex');
    const remembered = remember === true;
    const durationMs = remembered ? REMEMBERED_SESSION_DURATION_MS : SESSION_DURATION_MS;
    const session = { id: sessionIdForToken(token), expiresAt: now() + durationMs, remembered };
    sessions.set(session.id, session);
    if (remembered) {
      try { persist(); } catch (error) {
        sessions.delete(session.id);
        throw error;
      }
    }
    return { token, session, durationMs };
  }

  function remove(id) {
    const session = sessions.get(id);
    const removed = sessions.delete(id);
    if (session?.remembered) dirty = true;
    // A failed write must remain pending even though the token is already
    // invalid in memory. A later logout may only succeed after saving it.
    if (dirty) persist();
    return removed;
  }

  return {
    create,
    get: id => sessions.get(id),
    delete: remove,
    flush: () => { if (dirty) persist(); },
    [Symbol.iterator]: () => sessions[Symbol.iterator](),
  };
}

function scheduleSessionExpiry(expiresAt, onExpire, { now = Date.now, schedule = setTimeout, cancel = clearTimeout } = {}) {
  let timer;
  let stopped = false;
  function arm() {
    timer = schedule(check, Math.max(0, Math.min(expiresAt - now(), MAX_TIMEOUT_MS)));
    timer.unref?.();
  }
  function check() {
    if (stopped) return;
    const remaining = expiresAt - now();
    if (remaining <= 0) {
      stopped = true;
      onExpire();
      return;
    }
    arm();
  }
  // Always defer the first check so a just-expired socket is registered by
  // its caller before revocation closes all connections for that session.
  arm();
  return () => {
    stopped = true;
    if (timer !== undefined) cancel(timer);
  };
}

module.exports = { createSessionStore, sessionIdForToken, scheduleSessionExpiry, SESSION_DURATION_MS, REMEMBERED_SESSION_DURATION_MS };
