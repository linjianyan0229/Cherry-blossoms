<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  loadVersion: { type: Function, required: true },
  checkUpdates: { type: Function, required: true },
  saveSettings: { type: Function, required: true },
  startUpdate: { type: Function, required: true },
})
const info = ref(null)
const pending = ref('')
const error = ref('')
const notice = ref('')
const autoUpdate = ref(false)
const interval = ref(60)
const confirmUpdate = ref(false)
let active = true, timer, initialVersion = '', sequence = 0
const updater = computed(() => info.value?.updater)
const dirty = computed(() => info.value && (autoUpdate.value !== updater.value.settings.auto_update || interval.value !== updater.value.settings.interval_minutes))
const disabled = computed(() => Boolean(pending.value || updater.value?.busy))
const canUpdate = computed(() => info.value?.update_available && updater.value?.connected && !disabled.value)
const refreshedVersion = computed(() => initialVersion && info.value?.current_version !== initialVersion)
const checkedTime = computed(() => info.value?.checked_at ? new Date(info.value.checked_at).toLocaleString() : '尚未检测')
function apply(value, reset = false) {
  info.value = value
  if (!initialVersion) initialVersion = value.current_version
  if (reset) { autoUpdate.value = value.updater.settings.auto_update; interval.value = value.updater.settings.interval_minutes }
}
async function run(action) {
  if (pending.value) return
  const ticket = ++sequence
  pending.value = action; error.value = ''; notice.value = ''
  try {
    if (action === 'load') { const value = await props.loadVersion(); if (active && ticket === sequence) apply(value, !info.value) }
    if (action === 'check') { const value = await props.checkUpdates(); if (active) { apply(value); notice.value = value.update_available ? '检测到新版本，可更新 Docker 服务。' : value.latest ? '当前已是最新正式版本。' : 'GitHub 暂无已发布的正式版本。' } }
    if (action === 'save') { const value = await props.saveSettings({ auto_update: autoUpdate.value, interval_minutes: interval.value }); if (active) { apply(value, true); notice.value = '自动更新设置已保存。' } }
    if (action === 'update') { await props.startUpdate(info.value.latest.version); if (active) { confirmUpdate.value = false; notice.value = '更新请求已提交。更新期间连接会短暂中断，请等待服务恢复。' } }
  } catch (reason) { if (active && reason?.name !== 'AbortError') error.value = reason?.message || '操作失败，请稍后重试。' }
  finally { if (active) pending.value = '' }
}
async function poll() {
  if (!active || pending.value) return
  const ticket = ++sequence
  try { const value = await props.loadVersion(); if (active && ticket === sequence) apply(value) } catch {}
}
function reload() { window.location.reload() }
onMounted(() => { run('load'); timer = setInterval(poll, 5000) })
onBeforeUnmount(() => { active = false; sequence += 1; clearInterval(timer) })
</script>

<template>
  <div class="system-updates" :aria-busy="Boolean(pending)">
    <p v-if="error" class="update-error" role="alert">{{ error }}</p>
    <p v-if="notice" class="update-notice" role="status">{{ notice }}</p>
    <div v-if="!info" class="update-card update-loading">
      <p>正在读取版本与更新服务状态…</p>
      <button v-if="error" type="button" class="update-button" :disabled="disabled" @click="run('load')">重新加载</button>
    </div>
    <div v-else class="update-bento">
      <section class="update-card" aria-labelledby="update-version-title">
        <div class="update-card-heading">
          <div>
            <p class="update-eyebrow">RELEASE STREAM</p>
            <h2 id="update-version-title">版本检测</h2>
          </div>
          <span class="update-badge" :class="{ 'has-update': info.update_available }">
            {{ info.update_available ? '发现新版本' : info.latest ? '已是最新版本' : '等待检测' }}
          </span>
        </div>

        <dl class="update-versions">
          <div class="version-slot">
            <dt>当前运行版本</dt>
            <dd>v{{ info.current_version }}</dd>
          </div>
          <div class="version-slot is-target">
            <dt>最新正式版本</dt>
            <dd>{{ info.latest ? `v${info.latest.version}` : '暂无版本信息' }}</dd>
          </div>
          <div class="version-slot is-full">
            <dt>上次检测时间</dt>
            <dd class="update-time">{{ checkedTime }}</dd>
          </div>
        </dl>

        <p class="update-hint">仅检测 GitHub 已发布的正式版本，不安装预发布版本，也不会降级。</p>
        <div class="update-actions">
          <button id="check-system-update" class="update-button" type="button" :disabled="disabled" @click="run('check')">
            {{ pending === 'check' ? '正在检测…' : '检测新版本' }}
          </button>
          <a v-if="info.latest" :href="info.latest.url" target="_blank" rel="noopener noreferrer" class="update-link">
            查看 GitHub 发布页 ↗
          </a>
        </div>
        <details v-if="info.latest?.notes" class="update-release-notes">
          <summary>查看版本说明</summary>
          <pre>{{ info.latest.notes }}</pre>
        </details>
      </section>

      <section class="update-card" aria-labelledby="docker-update-title">
        <div class="update-card-heading">
          <div>
            <p class="update-eyebrow">DOCKER UPDATER</p>
            <h2 id="docker-update-title">Docker 更新调度</h2>
          </div>
          <span class="update-badge" :class="{ 'is-connected': updater.connected }">
            {{ updater.connected ? '更新服务已连接' : '更新服务未连接' }}
          </span>
        </div>

        <p v-if="!updater.connected" class="update-hint">
          请先使用发布版 Docker Compose 配置启用独立更新服务。源码运行模式仍可检测版本。
        </p>
        <p v-else class="update-hint">
          更新前自动备份持久化配置并保留旧镜像；新容器未通过健康检查时自动回滚。更新会短暂断开连接，内存消息与日志将清空。
        </p>

        <p v-if="updater.message" class="update-progress" role="status" aria-live="polite">{{ updater.message }}</p>

        <div v-if="refreshedVersion" class="update-confirm">
          <p>服务器已切换版本，请刷新以加载新的网页资源。</p>
          <button class="update-button" type="button" @click="reload">刷新页面</button>
        </div>
        <div v-else-if="confirmUpdate" class="update-confirm">
          <p>将更新至 v{{ info.latest.version }}。确认开始后请等待健康检查完成。</p>
          <div class="update-actions">
            <button id="confirm-system-update" class="update-button" type="button" :disabled="!canUpdate" @click="run('update')">确认更新</button>
            <button class="update-button update-secondary" type="button" :disabled="Boolean(pending)" @click="confirmUpdate = false">取消</button>
          </div>
        </div>
        <button v-else id="start-system-update" class="update-button" type="button" :disabled="!canUpdate" @click="confirmUpdate = true">
          {{ updater.busy ? '正在更新…' : '更新 Docker 服务' }}
        </button>

        <form class="update-auto-form" @submit.prevent="run('save')">
          <label class="update-auto-toggle">
            <input id="auto-update-enabled" v-model="autoUpdate" type="checkbox" :disabled="!updater.connected || disabled" />
            <span>
              <strong>自动更新正式版本</strong>
              <small>启用后按检测间隔自动安装新版本；默认关闭。</small>
            </span>
          </label>
          <div class="update-auto-options">
            <label for="update-interval">检测间隔（分钟）</label>
            <input id="update-interval" v-model.number="interval" type="number" min="15" max="1440" step="1" required :disabled="!updater.connected || disabled" />
            <button id="save-update-settings" type="submit" class="update-button update-secondary" :disabled="!dirty || !updater.connected || disabled">
              {{ pending === 'save' ? '正在保存…' : '保存设置' }}
            </button>
          </div>
        </form>
      </section>
    </div>
  </div>
</template>

<style scoped>
.system-updates { display: grid; gap: 16px; min-width: 0; width: 100%; }
.update-bento {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
  align-items: start;
}
.update-card {
  padding: 24px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  box-shadow: 0 8px 24px var(--color-shadow);
  min-width: 0;
  animation: cardCascade 240ms var(--ease-spring) backwards;
}
.update-card:nth-child(2) { animation-delay: 45ms; }
.update-loading { text-align: center; padding: 36px 20px; color: var(--color-text-muted); }
.update-card-heading,
.update-actions,
.update-auto-options { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
.update-card-heading { justify-content: space-between; margin-bottom: 18px; }
.update-eyebrow { margin: 0 0 4px; color: var(--color-accent); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; }
h2 { margin: 0; font-size: 18px; font-weight: 700; color: var(--color-text); }
.update-badge {
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--color-border);
  color: var(--color-text-secondary);
  background: var(--color-surface-muted);
  font-size: 11px;
  font-weight: 600;
}
.update-badge.has-update {
  border-color: var(--color-accent-border);
  color: var(--color-accent);
  background: var(--color-accent-soft);
}
.update-badge.is-connected {
  border-color: var(--color-success-border);
  color: var(--color-success);
  background: var(--color-success-soft);
}
.update-versions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin: 0 0 18px;
}
.version-slot {
  padding: 14px 16px;
  background: var(--color-surface-muted);
  border: 1px solid var(--color-border);
  border-radius: 12px;
}
.version-slot.is-target {
  border-color: var(--color-accent-border);
  background: var(--color-accent-soft);
}
.version-slot.is-full {
  grid-column: 1 / -1;
}
dt { color: var(--color-text-muted); font-size: 11px; margin-bottom: 6px; font-weight: 500; }
dd { margin: 0; font-size: 22px; font-weight: 750; overflow-wrap: anywhere; color: var(--color-text); font-variant-numeric: tabular-nums; }
.version-slot.is-target dd { color: var(--color-accent); }
dd.update-time { font-size: 13px; font-weight: 600; line-height: 1.5; }
.update-hint,
.update-progress { color: var(--color-text-secondary); font-size: 12px; line-height: 1.8; margin: 12px 0 16px; }
.update-progress {
  padding: 11px 14px;
  border-left: 3px solid var(--color-accent);
  background: var(--color-surface-muted);
  border-radius: 8px;
  font-weight: 500;
}
.update-button {
  border: 1px solid var(--color-accent);
  background: var(--color-accent);
  color: var(--color-on-accent);
  border-radius: 10px;
  padding: 9px 16px;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  max-width: 100%;
  transition: background-color var(--dur-fast) ease, transform var(--dur-fast) var(--ease-spring);
}
.update-button:hover:not(:disabled) { background: var(--color-accent-hover); transform: translateY(-1px); }
.update-button:disabled,
input:disabled { opacity: 0.5; cursor: not-allowed; }
.update-secondary {
  background: var(--color-surface);
  color: var(--color-text);
  border-color: var(--color-border-strong);
}
.update-secondary:hover:not(:disabled) { background: var(--color-surface-hover); border-color: var(--color-accent-border); color: var(--color-accent); }
.update-link { color: var(--color-accent); font-size: 12px; font-weight: 600; text-decoration: none; overflow-wrap: anywhere; }
.update-link:hover { text-decoration: underline; }
button:focus-visible,
input:focus-visible,
a:focus-visible,
summary:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
.update-release-notes {
  margin-top: 18px;
  border-top: 1px solid var(--color-border);
  padding-top: 14px;
  color: var(--color-text-secondary);
  font-size: 12px;
}
summary { cursor: pointer; font-weight: 600; color: var(--color-text); }
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: 12px/1.75 ui-monospace, Consolas, monospace;
  max-height: 280px;
  overflow-y: auto;
  padding: 12px;
  margin: 10px 0 0;
  border-radius: 10px;
  background: var(--color-surface-muted);
  border: 1px solid var(--color-border);
}
.update-auto-form { border-top: 1px solid var(--color-border); margin-top: 22px; padding-top: 18px; }
.update-auto-toggle { display: flex; align-items: flex-start; gap: 10px; color: var(--color-text); cursor: pointer; }
.update-auto-toggle input { margin: 3px 0 0; accent-color: var(--color-accent); flex: 0 0 auto; }
.update-auto-toggle span { display: grid; gap: 4px; font-size: 13px; }
.update-auto-toggle small { color: var(--color-text-muted); font-size: 12px; line-height: 1.65; }
.update-auto-options { margin-top: 16px; font-size: 12px; color: var(--color-text-secondary); }
.update-auto-options input {
  width: 96px;
  min-width: 0;
  background: var(--color-surface-muted);
  color: var(--color-text);
  border: 1px solid var(--color-border-strong);
  padding: 8px 10px;
  border-radius: 9px;
  font: inherit;
}
.update-confirm {
  border: 1px solid var(--color-accent-border);
  background: var(--color-accent-soft);
  padding: 14px 16px;
  border-radius: 12px;
  color: var(--color-text);
  font-size: 12px;
  line-height: 1.75;
  animation: rowArrival 200ms var(--ease-spring) both;
}
.update-confirm p { margin: 0 0 12px; font-weight: 500; }
.update-error,
.update-notice { padding: 12px 16px; margin: 0; border-radius: 11px; font-size: 12px; font-weight: 500; line-height: 1.7; overflow-wrap: anywhere; }
.update-error { color: var(--color-danger); background: var(--color-danger-soft); border: 1px solid var(--color-danger-border); }
.update-notice { color: var(--color-accent); background: var(--color-accent-soft); border: 1px solid var(--color-accent-border); }
@media (max-width: 920px) {
  .update-bento { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 480px) {
  .update-card { padding: 16px; }
  .update-versions { grid-template-columns: minmax(0, 1fr); }
  .update-card-heading { align-items: flex-start; flex-direction: column; }
  dd { font-size: 19px; }
  .update-auto-options { align-items: stretch; }
  .update-auto-options label { width: 100%; }
}
</style>
