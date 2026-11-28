const config = require('../release-config.json');
const CURRENT_VERSION = require('../package.json').version;
const MAX_RELEASE_BYTES = 256 * 1024;

function versionParts(value) {
  if (typeof value !== 'string' || !/^v?(0|[1-9][0-9]*)[.](0|[1-9][0-9]*)[.](0|[1-9][0-9]*)$/.test(value)) return null;
  const parts = value.replace(/^v/, '').split('.').map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}
function normalizeVersion(value) {
  const parts = versionParts(value);
  return parts ? parts.join('.') : null;
}
function newerVersion(candidate, current) {
  const a = versionParts(candidate), b = versionParts(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}
function updateError(statusCode, message) { return Object.assign(new Error(message), { statusCode }); }

async function fetchLatestRelease({ fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      (async () => {
        const response = await fetchImpl('https://api.github.com/repos/' + config.repository + '/releases/latest', {
          signal: controller.signal, redirect: 'error',
          headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'Cherry-blossoms/' + CURRENT_VERSION },
        });
        if (response.status === 404) return null;
        if (!response.ok) throw updateError(502, response.status === 403 || response.status === 429 ? 'GitHub 请求受限，请稍后重试。' : '无法获取 GitHub 版本信息。');
        if (Number(response.headers.get('content-length') || 0) > MAX_RELEASE_BYTES) throw updateError(502, '版本信息响应过大。');
        if (!response.body) throw updateError(502, '版本信息为空。');
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > MAX_RELEASE_BYTES) { controller.abort(); throw updateError(502, '版本信息响应过大。'); }
          chunks.push(Buffer.from(chunk));
        }
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const version = normalizeVersion(data.tag_name);
        if (!version || data.draft !== false || data.prerelease !== false) throw updateError(502, '发布版本信息无效。');
        return { version, tag: data.tag_name, url: 'https://github.com/' + config.repository + '/releases/tag/' + encodeURIComponent(data.tag_name),
          published_at: typeof data.published_at === 'string' && Number.isFinite(Date.parse(data.published_at)) ? data.published_at : null,
          notes: typeof data.body === 'string' ? data.body.slice(0, 10000) : '' };
      })(),
      new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(updateError(504, '检测版本超时，请稍后重试。')); }, timeoutMs); }),
    ]);
  } catch (error) {
    if (error.statusCode) throw error;
    throw updateError(502, '无法连接 GitHub 版本服务，请稍后重试。');
  } finally { clearTimeout(timer); controller.abort(); }
}

function createReleaseChecker({ fetchImpl = globalThis.fetch, now = Date.now, cacheMs = 60000 } = {}) {
  let release = null, checkedAt = null, checked = 0, pending = null;
  async function check() {
    if (pending) return pending;
    if (checkedAt && now() - checked < cacheMs) return { latest: release, checked_at: checkedAt };
    pending = fetchLatestRelease({ fetchImpl }).then(value => {
      release = value; checked = now(); checkedAt = new Date(checked).toISOString();
      return { latest: release, checked_at: checkedAt };
    }).finally(() => { pending = null; });
    return pending;
  }
  return { check, get: () => ({ latest: release, checked_at: checkedAt }) };
}
module.exports = { config, CURRENT_VERSION, normalizeVersion, newerVersion, fetchLatestRelease, createReleaseChecker, updateError, MAX_RELEASE_BYTES };
