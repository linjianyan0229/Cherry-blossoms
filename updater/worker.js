const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const zlib = require('node:zlib');
const { config, normalizeVersion, newerVersion, fetchLatestRelease } = require('../src/releases');
const { safeRead, ensureDirectory, atomicWrite, DEFAULT_SETTINGS, normalizeUpdateSettings, BUSY_PHASES } = require('../src/update-control');
const exec = promisify(execFile);
const TARGET = 'onebot11-web-console';
const SERVICE = 'onebot-console';
const SOURCE = 'https://github.com/' + config.repository;
const PRESERVED_ENV = ['ADMIN_USERNAME', 'ADMIN_PASSWORD', 'ONEBOT_ACCESS_TOKEN', 'ONEBOT_HTTP_SECRET', 'COOKIE_SECURE', 'SESSION_STORE_PATH', 'BOT_SETTINGS_PATH', 'PROVIDER_SETTINGS_PATH', 'ONEBOT_PUBLIC_WS_URL', 'ONEBOT_ADVERTISED_HOST', 'UPDATE_STATE_DIR'];

async function docker(args, { env = process.env, binary = false, maxBuffer = 2 * 1024 * 1024 } = {}) {
  const result = await exec('docker', args, { env, encoding: binary ? null : 'utf8', maxBuffer, timeout: 10 * 60 * 1000, windowsHide: true });
  return result.stdout;
}
function envValues(container) { return Object.fromEntries(container.Config.Env.map(pair => { const i = pair.indexOf('='); return [pair.slice(0, i), pair.slice(i + 1)]; })); }
function dataMounts(container) { return container.Mounts.filter(m => ['/app/data', '/app/updates'].includes(m.Destination)).map(m => ({ destination: m.Destination, name: m.Name, source: m.Source, rw: m.RW })).sort((a, b) => a.destination.localeCompare(b.destination)); }
function targetProject(container) {
  const labels = container.Config.Labels || {};
  const project = labels['com.docker.compose.project'];
  if (labels['com.docker.compose.service'] !== SERVICE || !/^[a-z0-9][a-z0-9_-]{0,100}$/.test(project || '') || container.Name !== '/' + TARGET) throw new Error('Unexpected target container');
  return project;
}
function createUpdater({ directory = '/updates', runDocker = docker, getRelease = fetchLatestRelease, now = Date.now, ownFiles = process.getuid?.() === 0 } = {}) {
  ensureDirectory(directory);
  if (ownFiles) { fs.chmodSync(directory, 0o700); fs.chownSync(directory, 1000, 1000); }
  const file = name => path.join(directory, name);
  const write = (name, value) => atomicWrite(file(name), value, { owner: ownFiles ? { uid: 1000, gid: 1000 } : null });
  let state = { phase: 'idle', message: '等待检测版本。', heartbeat_at: new Date(now()).toISOString(), last_update_at: null };
  let running = false, lastCheck = 0, recovered = false;
  const publish = values => { state = { ...state, ...values, heartbeat_at: new Date(now()).toISOString() }; write('status.json', state); };
  const inspect = async reference => JSON.parse(await runDocker(['inspect', reference]))[0];
  function compose(project, image, environment) {
    return runDocker(['compose', '-p', project, '--project-directory', '/deployment', '-f', '/deployment/compose.yaml', '-f', '/deployment/compose.release.yaml',
      'up', '-d', '--no-deps', '--no-build', '--force-recreate', '--pull', 'never', '--wait', '--wait-timeout', '90', SERVICE], { env: { ...process.env, ...environment, CONSOLE_IMAGE: image } });
  }
  async function currentVersion(container) {
    const labeled = normalizeVersion(container.Config.Labels?.['org.opencontainers.image.version']);
    if (labeled) return labeled;
    const value = await runDocker(['exec', TARGET, 'node', '-p', 'require("./package.json").version']);
    const version = normalizeVersion(String(value).trim());
    if (!version) throw new Error('Unknown installed version');
    return version;
  }
  async function recover() {
    const saved = safeRead(file('status.json'), {});
    if (!BUSY_PHASES.has(saved.phase) || !saved.rollback_image) return;
    if (!/^onebot11-web-console:rollback-[a-f0-9]{12}$/.test(saved.rollback_image) || !/^[a-z0-9][a-z0-9_-]{0,100}$/.test(saved.project || '')) throw new Error('Invalid recovery state');
    try {
      const live = await inspect(TARGET);
      targetProject(live);
      if (live.State?.Health?.Status === 'healthy' && await currentVersion(live) === saved.target_version) {
        publish({ phase: 'success', message: '上次更新已完成。', last_update_at: new Date(now()).toISOString(), target_version: saved.target_version });
        return;
      }
    } catch {}
    await compose(saved.project, saved.rollback_image, {});
    publish({ phase: 'rolled_back', message: '上次更新中断，已恢复旧版本。', target_version: saved.target_version });
  }
  async function apply(release, requestedVersion) {
    if (!release || release.version !== requestedVersion || !normalizeVersion(requestedVersion)) throw new Error('Requested release is no longer current');
    const before = await inspect(TARGET);
    const project = targetProject(before);
    const installed = await currentVersion(before);
    if (!newerVersion(release.version, installed)) { publish({ phase: 'idle', message: '当前已是最新版本。', target_version: null }); return; }
    const imageTag = config.image + ':v' + release.version;
    let recreateStarted = false;
    const rollback = 'onebot11-web-console:rollback-' + before.Image.replace('sha256:', '').slice(0, 12);
    const environment = envValues(before);
    try {
      publish({ phase: 'pulling', message: '正在拉取已发布镜像…', target_version: release.version, rollback_image: null });
      await runDocker(['pull', imageTag]);
      const image = await inspect(imageTag);
      if (normalizeVersion(image.Config.Labels?.['org.opencontainers.image.version']) !== release.version || image.Config.Labels?.['org.opencontainers.image.source'] !== SOURCE) throw new Error('Image provenance does not match release');
      const pinned = image.RepoDigests?.find(value => value.startsWith(config.image + '@sha256:'));
      if (!pinned || !/^[a-z0-9/.-]+@sha256:[a-f0-9]{64}$/.test(pinned)) throw new Error('Missing immutable image digest');
      await runDocker(['image', 'tag', before.Image, rollback]);
      publish({ phase: 'backing_up', message: '正在备份持久化配置…', rollback_image: rollback, project });
      const backups = file('backups'); ensureDirectory(backups);
      const archive = await runDocker(['exec', TARGET, 'tar', '-czf', '-', '-C', '/app/data', '.'], { binary: true, maxBuffer: 16 * 1024 * 1024 });
      if (!Buffer.isBuffer(archive) || archive.length < 20) throw new Error('Empty configuration backup');
      zlib.gunzipSync(archive, { maxOutputLength: 32 * 1024 * 1024 });
      const backupFile = path.join(backups, String(now()) + '-' + release.version + '.tar.gz');
      const backupTemp = backupFile + '.tmp';
      let backupFd;
      try { backupFd = fs.openSync(backupTemp, 'wx', 0o600); fs.writeFileSync(backupFd, archive); fs.fsyncSync(backupFd); }
      finally { if (backupFd !== undefined) fs.closeSync(backupFd); }
      fs.renameSync(backupTemp, backupFile);
      publish({ phase: 'applying', message: '正在更新容器，连接会短暂中断…' });
      recreateStarted = true;
      await compose(project, pinned, environment);
      publish({ phase: 'verifying', message: '正在检查容器健康和配置保留情况…' });
      const after = await inspect(TARGET); targetProject(after);
      if (after.State?.Health?.Status !== 'healthy' || await currentVersion(after) !== release.version) throw new Error('New container is unhealthy');
      const nextEnv = envValues(after);
      if (PRESERVED_ENV.some(key => environment[key] !== nextEnv[key]) || JSON.stringify(dataMounts(before)) !== JSON.stringify(dataMounts(after))) throw new Error('Runtime configuration changed');
      publish({ phase: 'success', message: '更新完成，服务已通过健康检查，请刷新页面。', last_update_at: new Date(now()).toISOString() });
    } catch (error) {
      if (recreateStarted) {
        try {
          await compose(project, rollback, environment);
          const restored = await inspect(TARGET);
          if (restored.State?.Health?.Status !== 'healthy' || await currentVersion(restored) !== installed) throw new Error('Rollback health verification failed');
          publish({ phase: 'rolled_back', message: '更新未通过检查，已自动恢复旧版本。' });
        } catch { publish({ phase: 'error', message: '更新和自动回滚未完成，请管理员在服务器检查容器。' }); }
      } else publish({ phase: 'error', message: '更新准备失败，当前运行版本未变；请检查镜像访问、存储空间和更新服务日志。' });
      return false;
    }
    return true;
  }
  async function tick() {
    if (running) return;
    running = true;
    try {
      if (!recovered) { await recover(); recovered = true; }
      const request = safeRead(file('request.json'));
      let settings;
      try { settings = normalizeUpdateSettings(safeRead(file('settings.json'), DEFAULT_SETTINGS)); } catch { settings = DEFAULT_SETTINGS; }
      if (!request && lastCheck && now() - lastCheck < settings.interval_minutes * 60000) return;
      if (request) {
        fs.unlinkSync(file('request.json'));
        if (typeof request.id !== 'string' || !/^[a-f0-9-]{36}$/.test(request.id) || !normalizeVersion(request.version)) throw new Error('Invalid update request');
      }
      publish({ phase: 'checking', message: '正在检测 GitHub 正式版本…', target_version: request?.version || null });
      lastCheck = now();
      const release = await getRelease();
      write('release.json', { latest: release, checked_at: new Date(now()).toISOString() });
      if (request || (settings.auto_update && release)) await apply(release, request?.version || release.version);
      else publish({ phase: 'idle', message: release ? '版本信息已同步。' : '尚无已发布的正式版本。' });
    } catch { publish({ phase: 'error', message: '更新检测失败，请稍后重试或检查更新服务日志。' }); }
    finally { running = false; }
  }
  function heartbeat() { publish({}); }
  return { tick, heartbeat, apply, getState: () => ({ ...state }) };
}

async function main() {
  const updater = createUpdater({ directory: process.env.UPDATE_STATE_DIR || '/updates' });
  const heartbeat = setInterval(() => updater.heartbeat(), 5000);
  let stop = false;
  process.on('SIGTERM', () => { stop = true; clearInterval(heartbeat); });
  process.on('SIGINT', () => { stop = true; clearInterval(heartbeat); });
  while (!stop) { await updater.tick(); if (!stop) await new Promise(resolve => setTimeout(resolve, 5000)); }
}
if (require.main === module) main().catch(() => { console.error('Docker updater stopped unexpectedly.'); process.exitCode = 1; });
module.exports = { createUpdater, targetProject, dataMounts, PRESERVED_ENV };
