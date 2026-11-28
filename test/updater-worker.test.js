const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createUpdater } = require('../updater/worker');
const { atomicWrite, safeRead } = require('../src/update-control');
const { config } = require('../src/releases');
const release = { version: '0.0.2', tag: 'v0.0.2', notes: '', published_at: null };
function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'onebot-update-worker-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let current = '0.0.1', composeCount = 0, time = 100000;
  const commands = [];
  const makeContainer = version => ({ Name: '/onebot11-web-console', Image: 'sha256:' + 'a'.repeat(64),
    Config: { Env: ['ADMIN_PASSWORD=retained-private-test-value', 'UPDATE_STATE_DIR=/app/updates'], Labels: { 'com.docker.compose.project': 'onebot11-web-console', 'com.docker.compose.service': 'onebot-console', 'org.opencontainers.image.version': version } },
    State: { Health: { Status: options.unhealthy && composeCount === 1 ? 'unhealthy' : 'healthy' } },
    Mounts: [{ Destination: '/app/data', Name: 'onebot11-web-console_session-data', Source: '/data-volume', RW: true }, { Destination: '/app/updates', Name: 'onebot11-web-console_update-state', Source: '/update-volume', RW: true }] });
  const runDocker = async (args, settings) => {
    commands.push({ args, settings });
    if (args[0] === 'inspect') {
      if (args[1] === 'onebot11-web-console') {
        const value = makeContainer(current);
        if (options.wrongTarget) value.Config.Labels['com.docker.compose.service'] = 'another-service';
        if (options.changedEnvironment && composeCount === 1) value.Config.Env[0] = 'ADMIN_PASSWORD=changed';
        return JSON.stringify([value]);
      }
      return JSON.stringify([{ Config: { Labels: { 'org.opencontainers.image.version': options.wrongVersion ? '0.0.3' : '0.0.2', 'org.opencontainers.image.source': 'https://github.com/' + config.repository } }, RepoDigests: [config.image + '@sha256:' + 'b'.repeat(64)] }]);
    }
    if (args[0] === 'pull' && options.pullFailure) throw new Error('Registry secret detail');
    if (args[0] === 'exec' && args.includes('tar')) { if (options.backupFailure) throw new Error('disk full'); return zlib.gzipSync('isolated persistent settings fixture'); }
    if (args[0] === 'compose') {
      composeCount++; current = settings.env.CONSOLE_IMAGE.includes('rollback-') ? '0.0.1' : '0.0.2';
      if (options.composeFailure && composeCount === 1) throw new Error('unhealthy new image');
      return '';
    }
    return '';
  };
  const worker = createUpdater({ directory, runDocker, getRelease: async () => release, now: () => time, ownFiles: false });
  return { directory, commands, worker, current: () => current, advance: value => { time += value; } };
}
test('Updater pins image digest, backs up settings, preserves environment and updates only target service', async t => {
  const { worker, commands, directory } = fixture(t);
  assert.equal(await worker.apply(release, '0.0.2'), true);
  assert.equal(worker.getState().phase, 'success');
  assert.equal(fs.readdirSync(path.join(directory, 'backups')).length, 1);
  const up = commands.find(c => c.args[0] === 'compose');
  assert.equal(up.settings.env.ADMIN_PASSWORD, 'retained-private-test-value');
  assert.equal(up.settings.env.CONSOLE_IMAGE, config.image + '@sha256:' + 'b'.repeat(64));
  assert.equal(up.args.at(-1), 'onebot-console');
  assert.ok(up.args.includes('--no-deps') && up.args.includes('--wait'));
  assert.equal(commands.some(c => c.args.includes('down') || c.args.includes('prune')), false);
});
test('Image pull, provenance and backup failures leave live container untouched', async t => {
  for (const options of [{ pullFailure: true }, { wrongVersion: true }, { backupFailure: true }]) {
    const { worker, commands } = fixture(t, options);
    assert.equal(await worker.apply(release, '0.0.2'), false);
    assert.equal(worker.getState().phase, 'error');
    assert.equal(commands.some(c => c.args[0] === 'compose'), false);
    assert.equal(worker.getState().message.includes('Registry secret detail'), false);
  }
});
test('Failed health checks, changed credentials and Compose errors restore previous image', async t => {
  for (const options of [{ unhealthy: true }, { changedEnvironment: true }, { composeFailure: true }]) {
    const { worker, commands, current } = fixture(t, options);
    assert.equal(await worker.apply(release, '0.0.2'), false);
    assert.equal(worker.getState().phase, 'rolled_back');
    assert.equal(current(), '0.0.1');
    assert.equal(commands.filter(c => c.args[0] === 'compose').length, 2);
    assert.match(commands.filter(c => c.args[0] === 'compose').at(-1).settings.env.CONSOLE_IMAGE, /^onebot11-web-console:rollback-/);
  }
});
test('Foreign target and unverified version are rejected before pulling images', async t => {
  const { worker, commands } = fixture(t, { wrongTarget: true });
  await assert.rejects(worker.apply(release, '0.0.2'));
  await assert.rejects(worker.apply(release, '0.0.3'));
  assert.equal(commands.some(c => c.args[0] === 'pull'), false);
});
test('Background detection defaults to manual and auto-update setting persists across worker instances', async t => {
  const { worker, directory, commands, advance } = fixture(t);
  await worker.tick();
  assert.equal(commands.some(c => c.args[0] === 'pull'), false);
  atomicWrite(path.join(directory, 'settings.json'), { auto_update: true, interval_minutes: 15 });
  advance(15 * 60000 + 1);
  await worker.tick();
  assert.equal(worker.getState().phase, 'success');
  assert.equal(safeRead(path.join(directory, 'settings.json')).auto_update, true);
});
test('Interrupted update recovery reuses old image, never an arbitrary shared-state image', async t => {
  const { worker, directory, commands } = fixture(t);
  atomicWrite(path.join(directory, 'status.json'), { phase: 'applying', target_version: '0.0.2', rollback_image: 'malicious.example/arbitrary:image', project: 'onebot11-web-console' });
  await worker.tick();
  assert.equal(commands.length, 0);
  assert.equal(worker.getState().phase, 'error');
});
