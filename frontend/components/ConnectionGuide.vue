<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Connection, CopyDocument } from '@element-plus/icons-vue'
import { connectionConfigJson, connectionSourceLabel, isLoopbackConnection, normalizeConnectionUrl } from '../utils/connection-config.js'

defineProps({ gatewayStatus: { type: Object, default: null } })

const host = ref('')
const metadata = ref({ url: '', source: 'manual', requires_host: true })
const metadataBusy = ref(true)
const metadataError = ref('')
const addressError = ref('')
const dialogOpen = ref(false)
const generating = ref(false)
const generated = ref(null)
const generationError = ref('')
const copyStatus = ref('')
const tokenVisible = ref(false)
const jsonVisible = ref(false)
const advancedOpen = ref(false)
const endpoint = computed(() => normalizeConnectionUrl(host.value))
const sourceLabel = computed(() => metadata.value.url && endpoint.value === metadata.value.url ? connectionSourceLabel(metadata.value.source) : '自定义适配器接入地址')
const configJson = computed(() => generated.value ? connectionConfigJson(generated.value.config) : '')
let active = true
let generation = 0
let metadataController = null
let generateController = null

function clearGenerated() {
  generation += 1
  generateController?.abort()
  generateController = null
  generated.value = null
  generating.value = false
  generationError.value = ''
  copyStatus.value = ''
  tokenVisible.value = false
  jsonVisible.value = false
}

async function loadMetadata() {
  const controller = new AbortController()
  metadataController = controller
  try {
    const response = await fetch('/api/connection-config', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
    if (!response.ok) throw new Error(response.status === 401 ? '登录已过期，请重新登录。' : '暂时无法读取默认地址，你仍可手动填写。')
    const data = await response.json()
    if (!active || controller.signal.aborted) return
    const url = normalizeConnectionUrl(data?.url)
    metadata.value = { url, source: typeof data?.source === 'string' ? data.source : 'manual', requires_host: !url }
    if (!host.value.trim()) host.value = url
  } catch (error) {
    if (active && !controller.signal.aborted) metadataError.value = error.name === 'TypeError' ? '网络连接失败，请手动填写接入地址或稍后重试。' : error.message
  } finally {
    if (active) metadataBusy.value = false
    if (metadataController === controller) metadataController = null
  }
}

async function generateConfig() {
  if (generating.value) return
  if (!endpoint.value) {
    addressError.value = '请填写有效的 IP、域名或完整 ws/wss 地址，不要填写监听地址、账号信息或查询参数。'
    return
  }
  clearGenerated()
  dialogOpen.value = true
  generating.value = true
  const epoch = generation
  const controller = new AbortController()
  generateController = controller
  try {
    const response = await fetch('/api/connection-config', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ host: endpoint.value }),
    })
    if (!response.ok) throw new Error(response.status === 401 ? '登录已过期，请重新登录后生成配置。' : response.status === 400 ? '服务器未接受该地址，请关闭后检查填写内容。' : '暂时无法生成配置，请稍后重试。')
    const data = await response.json()
    if (!active || controller.signal.aborted || epoch !== generation || !dialogOpen.value) return
    const url = normalizeConnectionUrl(data?.url)
    const client = data?.config?.network?.websocketClients?.[0]
    if (!url || typeof data?.token !== 'string' || !data.token || client?.url !== url || client?.token !== data.token) throw new Error('服务器返回的配置不完整，请稍后重试。')
    generated.value = { url, token: data.token, config: data.config }
  } catch (error) {
    if (active && !controller.signal.aborted && epoch === generation) generationError.value = error.name === 'TypeError' ? '网络连接失败，请关闭后重试。' : error.message
  } finally {
    if (epoch === generation) generating.value = false
    if (generateController === controller) generateController = null
  }
}

async function copy(value, label) {
  const epoch = generation
  try {
    await navigator.clipboard.writeText(value)
    if (active && epoch === generation) copyStatus.value = `${label}已复制`
  } catch {
    if (active && epoch === generation) copyStatus.value = '浏览器未允许复制，请选择内容后手动复制。'
  }
}

watch(host, () => { addressError.value = '' }, { flush: 'sync' })
watch(dialogOpen, open => { if (!open) clearGenerated() }, { flush: 'sync' })
onMounted(loadMetadata)
onBeforeUnmount(() => { active = false; metadataController?.abort(); clearGenerated() })
</script>

<template>
  <section class="connection-guide" aria-label="NapCat 接入教程">
    <div class="guide-intro">
      <Connection class="guide-intro-icon" aria-hidden="true" />
      <div><h2>在 NapCat 中添加一个连接</h2><p>先登录 QQ，再新增反向 WebSocket。按下面三步完成即可开始接收事件。</p></div>
    </div>

    <ol class="guide-steps">
      <li><h3>打开网络配置</h3><p>进入 NapCat WebUI，确认 QQ 已登录。在「网络配置」中选择「新建」。</p></li>
      <li><h3>新增反向 WebSocket</h3><p>选择「WebSocket 客户端 / 反向 WebSocket」，启用连接，角色使用 Universal（双向）。</p></li>
      <li><h3>填写并保存</h3><p>点击下方「生成配置」，复制连接地址和 Token；消息格式选 array，保存后等待网关状态更新。</p></li>
    </ol>

    <div class="guide-config-card">
      <div class="guide-card-heading"><div><h2>生成你的连接配置</h2><p>使用适配器能访问的服务器 IP、域名或完整 WebSocket 地址。</p></div><span class="guide-protocol">OneBot 11</span></div>
      <form class="guide-form" @submit.prevent="generateConfig">
        <label for="connection-host">服务器 / WebSocket 地址</label>
        <div class="guide-input-row"><input id="connection-host" v-model="host" autocomplete="off" spellcheck="false" placeholder="例如 172.23.0.1 或 wss://bot.example.com/onebot/v11/ws" :aria-invalid="Boolean(addressError)" aria-describedby="connection-host-hint" /><button type="submit" class="guide-generate" :disabled="generating">生成配置</button></div>
        <p v-if="addressError" class="guide-error" role="alert">{{ addressError }}</p>
        <p v-else-if="metadataBusy" id="connection-host-hint" class="guide-hint">正在读取默认接入地址…</p>
        <p v-else-if="metadataError" id="connection-host-hint" class="guide-hint">{{ metadataError }}</p>
        <p v-else id="connection-host-hint" class="guide-hint">{{ endpoint ? sourceLabel : '当前没有可确认的默认地址，请先填写' }}。仅点击生成配置时读取访问 Token。</p>
      </form>
      <div v-if="endpoint" class="guide-address-preview"><span>反向 WS</span><code>{{ endpoint }}</code></div>
      <div class="guide-network-note" :class="{ warning: isLoopbackConnection(host) }"><strong>容器接入提醒</strong><p>NapCat 与控制台在不同容器时，localhost / 127.0.0.1 指向 NapCat 自己。请填写容器可达的宿主机网关、同网络服务名，或已映射到反向 WS 的域名。网页地址的端口映射不代表 3004 也已开放。</p></div>
    </div>

    <details class="guide-advanced" :open="advancedOpen" @toggle="advancedOpen = $event.target.open"><summary>连接参数与已有配置说明</summary><div><p>生成条目使用 Universal 双向连接、array 消息格式、30 秒心跳、5 秒重连，并关闭自身消息上报。</p><p>在 NapCat 中<strong>新增</strong>网络条目即可，保留已有的 HTTP 服务、其他 WebSocket 和 QQ 登录配置。控制台账号密码用于网页登录，访问 Token 用于适配器鉴权。</p><p>如果通过反向代理使用 wss，请填写完整路径与端口，并确认代理支持 WebSocket Upgrade，目标指向控制台的 3004 端口。</p></div></details>

    <el-dialog v-model="dialogOpen" title="NapCat 连接配置" width="min(700px, calc(100vw - 28px))" top="6vh" destroy-on-close :close-on-click-modal="false" class="connection-config-dialog">
      <div class="guide-dialog-body">
        <p class="guide-secret-note">以下配置包含适配器访问 Token，请仅保存到你的 NapCat，勿截图或公开分享。</p>
        <p v-if="generating" class="guide-loading" role="status">正在安全读取配置…</p>
        <p v-else-if="generationError" class="guide-error" role="alert">{{ generationError }}</p>
        <template v-else-if="generated">
          <div class="guide-copy-field"><label for="generated-ws-url">WebSocket 地址</label><div><input id="generated-ws-url" :value="generated.url" readonly /><button type="button" @click="copy(generated.url, 'WebSocket 地址')"><CopyDocument aria-hidden="true" />复制地址</button></div></div>
          <div class="guide-copy-field"><label for="generated-ws-token">访问 Token</label><div><input id="generated-ws-token" :value="generated.token" :type="tokenVisible ? 'text' : 'password'" readonly autocomplete="off" /><button type="button" class="guide-token-toggle" @click="tokenVisible = !tokenVisible">{{ tokenVisible ? '隐藏' : '显示' }}</button><button type="button" @click="copy(generated.token, '访问 Token')"><CopyDocument aria-hidden="true" />复制 Token</button></div></div>
          <div class="guide-generated-parameters"><span>消息格式 <strong>array</strong></span><span>心跳 <strong>30 秒</strong></span><span>重连 <strong>5 秒</strong></span><span>自身消息 <strong>关闭</strong></span></div>
          <div class="guide-json-heading"><button type="button" class="guide-json-toggle" :aria-expanded="jsonVisible" @click="jsonVisible = !jsonVisible">{{ jsonVisible ? '收起' : '查看' }}新增网络条目 JSON</button><button type="button" class="guide-copy-json" @click="copy(configJson, '网络条目 JSON')"><CopyDocument aria-hidden="true" />复制网络条目 JSON</button></div>
          <pre v-if="jsonVisible" class="guide-json" tabindex="0">{{ configJson }}</pre>
          <p class="guide-merge-note">JSON 仅包含新增的 network.websocketClients 条目。请合并到现有列表，不要整份覆盖 NapCat 配置，以免删除原有 HTTP 服务。</p>
          <p class="guide-copy-status" role="status" aria-live="polite">{{ copyStatus }}</p>
        </template>
      </div>
      <template #footer><button type="button" class="guide-close" @click="dialogOpen = false">关闭并清除配置</button></template>
    </el-dialog>
  </section>
</template>

<style scoped>
.connection-guide { display: grid; gap: 22px; min-width: 0; }
.guide-intro { display: flex; align-items: center; gap: 18px; padding: 24px; border: 1px solid var(--color-accent-border); border-radius: 12px; background: linear-gradient(110deg, var(--color-accent-soft), var(--color-surface-muted)); }
.guide-intro-icon { width: 36px; height: 36px; color: var(--color-accent); flex-shrink: 0; }
.guide-intro h2, .guide-card-heading h2 { margin: 0 0 6px; color: var(--color-text); font-size: 16px; font-weight: 600; }
.guide-intro p, .guide-card-heading p { margin: 0; color: var(--color-text-muted); font-size: 12px; line-height: 1.8; }
.guide-steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 22px; padding: 0; margin: 0; list-style: none; counter-reset: guide; }
.guide-steps li { position: relative; padding: 9px 0 9px 46px; counter-increment: guide; }
.guide-steps li::before { content: counter(guide, decimal-leading-zero); position: absolute; left: 0; top: 7px; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 10px; background: var(--color-accent-soft); color: var(--color-accent); font: 11px Consolas, monospace; }
.guide-steps h3 { margin: 0 0 7px; color: var(--color-text-secondary); font-size: 13px; font-weight: 500; }
.guide-steps p { margin: 0; color: var(--color-text-muted); font-size: 12px; line-height: 1.85; }
.guide-config-card { padding: 24px; border: 1px solid var(--color-border); border-radius: 12px; background: var(--color-surface); min-width: 0; }
.guide-card-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; margin-bottom: 22px; }
.guide-card-heading h2 { color: var(--color-text); font-size: 14px; }
.guide-card-heading p { color: var(--color-text-muted); }
.guide-protocol { flex-shrink: 0; padding: 4px 8px; border-radius: 5px; color: var(--color-accent); background: var(--color-accent-soft); font: 10px Consolas, monospace; }
.guide-form label, .guide-copy-field label { display: block; margin-bottom: 8px; color: var(--color-text-secondary); font-size: 12px; }
.guide-input-row { display: flex; gap: 12px; }
.guide-input-row input, .guide-copy-field input { width: 100%; min-width: 0; box-sizing: border-box; border: 1px solid var(--color-border-strong); border-radius: 7px; padding: 11px 12px; color: var(--color-text); background: var(--color-surface); font: 12px/1.5 Consolas, monospace; outline: none; }
.guide-input-row input:focus { border-color: var(--color-focus); box-shadow: 0 0 0 2px var(--color-accent-soft); }
.guide-input-row input::placeholder { color: var(--color-text-faint); font-size: 11px; }
.guide-generate, .guide-close { border: 1px solid var(--color-accent-border); border-radius: 7px; background: var(--color-accent); color: var(--color-on-accent); padding: 10px 20px; font-size: 12px; white-space: nowrap; cursor: pointer; }
.guide-generate:hover, .guide-close:hover { background: var(--color-accent-hover); }
.guide-generate:disabled { opacity: .65; cursor: wait; }
.guide-hint { margin: 9px 0 0; color: var(--color-text-muted); font-size: 11px; line-height: 1.8; }
.guide-error { margin: 9px 0 0; color: var(--color-danger); font-size: 12px; line-height: 1.8; }
.guide-address-preview { display: flex; align-items: flex-start; gap: 12px; padding: 13px 15px; margin-top: 20px; border-radius: 7px; background: var(--color-surface-muted); color: var(--color-text-muted); font-size: 11px; }
.guide-address-preview span { flex-shrink: 0; padding-top: 1px; }
.guide-address-preview code { color: var(--color-accent); overflow-wrap: anywhere; font: 12px/1.7 Consolas, monospace; }
.guide-network-note { margin-top: 18px; padding: 14px 16px; border-left: 3px solid var(--color-accent-border); background: var(--color-surface-muted); color: var(--color-text-secondary); border-radius: 0 6px 6px 0; }
.guide-network-note.warning { border-left-color: var(--color-warning); background: var(--color-warning-soft); }
.guide-network-note strong { color: var(--color-text-secondary); font-size: 12px; font-weight: 500; }
.guide-network-note p { margin: 5px 0 0; font-size: 11px; line-height: 1.85; }
.guide-advanced { border: 1px solid var(--color-border); border-radius: 9px; background: var(--color-surface); font-size: 12px; color: var(--color-text-secondary); }
.guide-advanced summary { padding: 17px 20px; cursor: pointer; color: var(--color-text-secondary); }
.guide-advanced > div { padding: 0 20px 14px; line-height: 1.9; }
.guide-advanced p { margin: 0 0 8px; }
.guide-advanced strong { color: var(--color-accent); font-weight: 500; }
:global(.connection-config-dialog) { display: flex; flex-direction: column; box-sizing: border-box; max-height: calc(100vh - 12vh); max-height: calc(100dvh - 12vh); }
:global(.connection-config-dialog .el-dialog__header), :global(.connection-config-dialog .el-dialog__footer) { flex-shrink: 0; }
:global(.connection-config-dialog .el-dialog__body) { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow: hidden; }
.guide-dialog-body { flex: 1 1 auto; min-height: 0; max-height: 66vh; overflow-y: auto; overscroll-behavior: contain; padding: 0 2px; }
.guide-secret-note { padding: 11px 13px; margin: 0 0 20px; border-radius: 7px; background: var(--color-warning-soft); color: var(--color-warning); font-size: 12px; line-height: 1.8; }
.guide-loading { color: var(--color-text-muted); text-align: center; padding: 24px 0; font-size: 13px; }
.guide-copy-field { margin-top: 17px; }
.guide-copy-field > div { display: flex; gap: 7px; }
.guide-copy-field input { background: var(--color-surface-muted); font-size: 11px; }
.guide-copy-field button, .guide-copy-json, .guide-json-toggle { display: inline-flex; align-items: center; justify-content: center; gap: 5px; flex-shrink: 0; border: 1px solid var(--color-accent-border); border-radius: 6px; background: var(--color-surface); color: var(--color-accent); font-size: 11px; padding: 8px 10px; cursor: pointer; white-space: nowrap; }
.guide-copy-field button svg, .guide-copy-json svg { width: 13px; height: 13px; }
.guide-copy-field .guide-token-toggle { border: 0; padding: 8px 3px; color: var(--color-text-muted); }
.guide-generated-parameters { display: flex; flex-wrap: wrap; gap: 8px 17px; margin: 18px 0; color: var(--color-text-muted); font-size: 11px; }
.guide-generated-parameters strong { margin-left: 4px; color: var(--color-text-secondary); font-weight: 500; }
.guide-json-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; margin-top: 20px; }
.guide-json-toggle { padding-left: 0; border: 0; color: var(--color-accent); }
.guide-json { box-sizing: border-box; max-height: 290px; overflow: auto; margin: 12px 0; padding: 15px; border: 1px solid var(--color-border); border-radius: 7px; background: var(--color-surface-muted); color: var(--color-text-secondary); white-space: pre; font: 11px/1.85 Consolas, monospace; }
.guide-merge-note { margin: 13px 0 0; color: var(--color-text-muted); font-size: 11px; line-height: 1.9; }
.guide-copy-status { min-height: 18px; color: var(--color-text-muted); font-size: 11px; margin: 8px 0 0; }
.connection-guide button:focus-visible, .guide-dialog-body button:focus-visible, .guide-close:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 3px; }
@media (max-width: 760px) { .connection-guide { gap: 16px; }.guide-intro { padding: 20px; gap: 13px; }.guide-intro h2 { font-size: 14px; }.guide-intro p { font-size: 11px; }.guide-intro-icon { width: 29px; height: 29px; }.guide-steps { grid-template-columns: 1fr; gap: 7px; }.guide-steps li { padding: 8px 0 8px 44px; }.guide-config-card { padding: 19px 16px; }.guide-card-heading { gap: 8px; }.guide-protocol { padding: 4px 6px; font-size: 9px; }.guide-input-row { flex-direction: column; gap: 10px; }.guide-generate { width: 100%; padding: 10px; }.guide-address-preview { flex-direction: column; gap: 5px; }.guide-copy-field > div { flex-wrap: wrap; }.guide-copy-field input { flex-basis: 100%; }.guide-copy-field button { padding: 8px 11px; }.guide-dialog-body { max-height: 64vh; }.guide-generated-parameters { gap: 9px 13px; }.guide-copy-json { font-size: 10px; } }
</style>
