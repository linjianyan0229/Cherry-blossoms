const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { CURRENT_VERSION, config, normalizeVersion, newerVersion, updateError } = require('./releases');
const DEFAULT_SETTINGS = { auto_update: false, interval_minutes: 60 };
const PHASES = new Set(['idle', 'checking', 'pulling', 'backing_up', 'applying', 'verifying', 'success', 'rolled_back', 'error']);
const BUSY_PHASES = new Set(['pulling', 'backing_up', 'applying', 'verifying']);

function safeRead(file, fallback = null) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw new Error('Unsafe update state');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
function ensureDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe update directory');
}
function atomicWrite(file, value, { exclusive = false, owner = null } = {}) {
  const temp = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    if (owner && process.platform !== 'win32') fs.fchownSync(fd, owner.uid, owner.gid);
    fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
    if (exclusive) { fs.linkSync(temp, file); fs.unlinkSync(temp); } else fs.renameSync(temp, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temp); } catch {}
  }
}
function normalizeUpdateSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2
    || typeof value.auto_update !== 'boolean' || !Number.isInteger(value.interval_minutes)
    || value.interval_minutes < 15 || value.interval_minutes > 1440) throw updateError(400, '自动更新设置无效；检测间隔应为 15–1440 分钟。');
  return { auto_update: value.auto_update, interval_minutes: value.interval_minutes };
}
function createUpdateControl({ directory = '', now = Date.now } = {}) {
  if (directory) ensureDirectory(directory);
  const file = name => path.join(directory, name);
  function readState() {
    if (!directory) return {};
    try { return safeRead(file('status.json'), {}) || {}; } catch { return {}; }
  }
  function get() {
    const raw = readState();
    const connected = Boolean(directory && typeof raw.heartbeat_at === 'string' && now() - Date.parse(raw.heartbeat_at) >= -10000 && now() - Date.parse(raw.heartbeat_at) < 45000);
    let settings = { ...DEFAULT_SETTINGS };
    try { if (directory) settings = normalizeUpdateSettings(safeRead(file('settings.json'), DEFAULT_SETTINGS)); } catch {}
    const phase = PHASES.has(raw.phase) ? raw.phase : 'idle';
    return { connected, settings, phase, busy: connected && BUSY_PHASES.has(phase),
      message: typeof raw.message === 'string' ? raw.message.slice(0, 300) : '',
      target_version: normalizeVersion(raw.target_version),
      last_update_at: typeof raw.last_update_at === 'string' ? raw.last_update_at : null,
      heartbeat_at: connected ? raw.heartbeat_at : null };
  }
  function saveSettings(value) {
    if (!directory || !get().connected) throw updateError(503, 'Docker 更新服务未连接，请先按部署文档启用更新服务。');
    const settings = normalizeUpdateSettings(value);
    try { atomicWrite(file('settings.json'), settings); } catch { throw updateError(503, '自动更新设置保存失败，原设置已保留。'); }
    return get();
  }
  function requestUpdate(version, release) {
    const state = get();
    if (!directory || !state.connected) throw updateError(503, 'Docker 更新服务未连接，请先按部署文档启用更新服务。');
    if (!normalizeVersion(version) || version !== release?.version || !newerVersion(version, CURRENT_VERSION)) throw updateError(409, '请先检测版本，并选择检测到的新版本。');
    if (state.busy) throw updateError(409, '正在更新，请等待当前任务完成。');
    const request = { id: crypto.randomUUID(), version, requested_at: new Date(now()).toISOString() };
    try { atomicWrite(file('request.json'), request, { exclusive: true }); }
    catch (error) { throw updateError(error.code === 'EEXIST' ? 409 : 503, error.code === 'EEXIST' ? '更新请求已提交，请等待处理。' : '更新请求保存失败，请重试。'); }
    return { accepted: true, job_id: request.id, version };
  }
  function publicRelease(value) {
    if (!value || !normalizeVersion(value.latest?.version)) return { latest: null, checked_at: null };
    const tag = value.latest.tag;
    if (normalizeVersion(tag) !== value.latest.version) return { latest: null, checked_at: null };
    return { latest: { version: value.latest.version, tag, url: 'https://github.com/' + config.repository + '/releases/tag/' + encodeURIComponent(tag),
      published_at: typeof value.latest.published_at === 'string' ? value.latest.published_at : null, notes: typeof value.latest.notes === 'string' ? value.latest.notes.slice(0, 10000) : '' },
    checked_at: typeof value.checked_at === 'string' ? value.checked_at : null };
  }
  function getRelease() { try { return directory ? publicRelease(safeRead(file('release.json'))) : { latest: null, checked_at: null }; } catch { return { latest: null, checked_at: null }; } }
  function saveRelease(value) { if (directory) { try { atomicWrite(file('release.json'), publicRelease(value)); } catch { throw updateError(503, '版本信息保存失败，请稍后重试。'); } } }
  return { get, saveSettings, requestUpdate, getRelease, saveRelease };
}
module.exports = { DEFAULT_SETTINGS, PHASES, BUSY_PHASES, safeRead, ensureDirectory, atomicWrite, normalizeUpdateSettings, createUpdateControl };
