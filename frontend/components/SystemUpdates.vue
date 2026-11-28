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
    <div v-if="!info" class="update-card">
      <p>正在读取版本信息…</p>
      <button v-if="error" type="button" class="update-button" :disabled="disabled" @click="run('load')">重新加载</button>
    </div>
    <template v-else>
      <section class="update-card" aria-labelledby="update-version-title">
        <div class="update-card-heading"><div><p class="update-eyebrow">VERSION</p><h2 id="update-version-title">版本检测</h2></div><span class="update-badge" :class="{ 'has-update': info.update_available }">{{ info.update_available ? '有新版本' : info.latest ? '已是最新版本' : '等待检测' }}</span></div>
        <dl class="update-versions"><div><dt>当前运行版本</dt><dd>v{{ info.current_version }}</dd></div><div><dt>最新正式版本</dt><dd>{{ info.latest ? `v${info.latest.version}` : '暂无版本信息' }}</dd></div><div><dt>上次检测</dt><dd class="update-time">{{ checkedTime }}</dd></div></dl>
        <p class="update-hint">仅检测 GitHub 已发布的正式版本，不安装预发布版本，也不会降级。</p>
        <div class="update-actions"><button id="check-system-update" class="update-button" type="button" :disabled="disabled" @click="run('check')">{{ pending === 'check' ? '正在检测…' : '检测新版本' }}</button><a v-if="info.latest" :href="info.latest.url" target="_blank" rel="noopener noreferrer">查看 GitHub 发布页</a></div>
        <details v-if="info.latest?.notes" class="update-release-notes"><summary>版本说明</summary><pre>{{ info.latest.notes }}</pre></details>
      </section>
      <section class="update-card" aria-labelledby="docker-update-title">
        <div class="update-card-heading"><div><p class="update-eyebrow">DOCKER</p><h2 id="docker-update-title">Docker 更新</h2></div><span class="update-badge">{{ updater.connected ? '更新服务已连接' : '更新服务未连接' }}</span></div>
        <p v-if="!updater.connected" class="update-hint">请先使用发布版 Docker Compose 配置启用独立更新服务。源码运行模式仍可检测版本。</p>
        <p v-else class="update-hint">更新前备份持久化配置并保留旧镜像；新容器未通过健康检查时自动回滚。更新会短暂断开连接，内存中的消息与日志会清空。</p>
        <p v-if="updater.message" class="update-progress" role="status" aria-live="polite">{{ updater.message }}</p>
        <div v-if="refreshedVersion" class="update-confirm"><p>服务器已切换版本，请刷新以加载新的网页资源。</p><button class="update-button" type="button" @click="reload">刷新页面</button></div>
        <div v-else-if="confirmUpdate" class="update-confirm"><p>将更新至 v{{ info.latest.version }}。确认开始后请等待健康检查完成。</p><div class="update-actions"><button id="confirm-system-update" class="update-button" type="button" :disabled="!canUpdate" @click="run('update')">确认更新</button><button class="update-button update-secondary" type="button" :disabled="Boolean(pending)" @click="confirmUpdate = false">取消</button></div></div>
        <button v-else id="start-system-update" class="update-button" type="button" :disabled="!canUpdate" @click="confirmUpdate = true">{{ updater.busy ? '正在更新…' : '更新 Docker 服务' }}</button>
        <form class="update-auto-form" @submit.prevent="run('save')">
          <label class="update-auto-toggle"><input id="auto-update-enabled" v-model="autoUpdate" type="checkbox" :disabled="!updater.connected || disabled"><span><strong>自动更新正式版本</strong><small>启用后按检测间隔自动安装新版本；默认关闭。</small></span></label>
          <div class="update-auto-options"><label for="update-interval">检测间隔（分钟）</label><input id="update-interval" v-model.number="interval" type="number" min="15" max="1440" step="1" required :disabled="!updater.connected || disabled"><button id="save-update-settings" type="submit" class="update-button update-secondary" :disabled="!dirty || !updater.connected || disabled">{{ pending === 'save' ? '正在保存…' : '保存设置' }}</button></div>
        </form>
      </section>
    </template>
  </div>
</template>

<style scoped>
.system-updates { display: grid; gap: 18px; min-width: 0; max-width: 1080px; }
.update-card { padding: 24px; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 16px; min-width: 0; }
.update-card-heading, .update-actions, .update-auto-options { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
.update-card-heading { justify-content: space-between; margin-bottom: 20px; }
.update-eyebrow { margin: 0 0 6px; color: var(--color-text-muted); font-size: 11px; letter-spacing: .12em; }
h2 { margin: 0; font-size: 18px; color: var(--color-text); }
.update-badge { padding: 6px 10px; border-radius: 8px; color: var(--color-text-secondary); background: var(--color-surface-muted); font-size: 12px; }
.update-badge.has-update { color: var(--color-accent); background: var(--color-accent-soft); }
.update-versions { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 20px; margin: 0 0 20px; }
dt { color: var(--color-text-secondary); font-size: 12px; margin-bottom: 10px; }
dd { margin: 0; font-size: 22px; font-weight: 650; overflow-wrap: anywhere; color: var(--color-text); }
dd.update-time { font-size: 14px; font-weight: 500; line-height: 1.6; }
.update-hint, .update-progress { color: var(--color-text-secondary); font-size: 13px; line-height: 1.8; margin: 12px 0 18px; }
.update-progress { padding: 12px; background: var(--color-surface-muted); border-radius: 8px; }
.update-button { border: 1px solid var(--color-accent); background: var(--color-accent); color: var(--color-on-accent); border-radius: 9px; padding: 10px 16px; font: inherit; font-size: 13px; cursor: pointer; max-width: 100%; }
.update-button:hover:not(:disabled) { background: var(--color-accent-hover); }
.update-button:disabled, input:disabled { opacity: .55; cursor: not-allowed; }
.update-secondary { background: var(--color-surface); color: var(--color-text); border-color: var(--color-border-strong); }
.update-secondary:hover:not(:disabled) { background: var(--color-surface-hover); }
a { color: var(--color-accent); font-size: 13px; overflow-wrap: anywhere; }
button:focus-visible, input:focus-visible, a:focus-visible, summary:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 3px; }
.update-release-notes { margin-top: 20px; border-top: 1px solid var(--color-border); padding-top: 14px; color: var(--color-text-secondary); font-size: 13px; }
summary { cursor: pointer; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; line-height: 1.8; max-height: 320px; overflow-y: auto; }
.update-auto-form { border-top: 1px solid var(--color-border); margin-top: 24px; padding-top: 20px; }
.update-auto-toggle { display: flex; align-items: flex-start; gap: 10px; color: var(--color-text); cursor: pointer; }
.update-auto-toggle input { margin: 3px 0 0; accent-color: var(--color-accent); flex: 0 0 auto; }
.update-auto-toggle span { display: grid; gap: 6px; font-size: 14px; }
.update-auto-toggle small { color: var(--color-text-secondary); font-size: 12px; line-height: 1.7; }
.update-auto-options { margin-top: 18px; font-size: 13px; color: var(--color-text-secondary); }
.update-auto-options input { width: 100px; min-width: 0; background: var(--color-surface); color: var(--color-text); border: 1px solid var(--color-border-strong); padding: 9px 10px; border-radius: 8px; font: inherit; }
.update-confirm { border: 1px solid var(--color-accent-border); background: var(--color-accent-soft); padding: 14px; border-radius: 10px; color: var(--color-text); font-size: 13px; line-height: 1.8; }
.update-confirm p { margin: 0 0 12px; }
.update-error, .update-notice { padding: 12px 16px; margin: 0; border-radius: 9px; font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; }
.update-error { color: var(--color-danger); background: var(--color-danger-soft); }
.update-notice { color: var(--color-accent); background: var(--color-accent-soft); }
@media (max-width: 760px) { .update-card { padding: 18px; } .update-versions { grid-template-columns: repeat(2, minmax(0, 1fr)); } .update-versions > div:last-child { grid-column: 1 / -1; } }
@media (max-width: 390px) { .update-card { padding: 14px; } .update-card-heading { align-items: flex-start; flex-direction: column; } dd { font-size: 20px; } .update-auto-options { align-items: stretch; } .update-auto-options label { width: 100%; } }
</style>
