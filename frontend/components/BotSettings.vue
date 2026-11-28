<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { BOT_SETTINGS_FIELDS, botSettingsToDraft, parseBotSettingsDraft, readBotSettings } from '../utils/bot-settings.js'
import { CUSTOM_PROVIDER_SOURCES, CUSTOM_PROVIDER_SOURCE_INFO, PROVIDER_IDS, PROVIDER_INFO, emptyProviderSettings, normalizeProviderModels, normalizeProviderSettings, providerSettingsPayload, providerSettingsToDraft } from '../utils/provider-settings.js'

const props = defineProps({
  loadSettings: { type: Function, required: true },
  saveSettings: { type: Function, required: true },
  loadProviderSettings: { type: Function, default: null },
  saveProviderSettings: { type: Function, default: null },
  fetchProviderModels: { type: Function, default: null },
})

const fields = [
  { key: 'trigger_commands', title: '触发指令', label: '指令', limit: 32, placeholder: '例如 /help，每行一个', hint: '最多 32 条，每条最多 32 个字，不含空白、控制字符或 CQ 码。留空时不限制触发指令。' },
  { key: 'user_whitelist', title: '用户白名单', label: '用户', limit: 500, placeholder: '每行输入一个 QQ 号', hint: '只用于私聊。最多 500 个不带前导零的正整数号码，每个最多 20 位。' },
  { key: 'group_whitelist', title: '群白名单', label: '群聊', limit: 500, placeholder: '每行输入一个群号', hint: '只用于群聊。群聊仅检查群白名单，不额外限制发言者的用户白名单。' },
]
const draft = reactive(Object.fromEntries(BOT_SETTINGS_FIELDS.map(key => [key, ''])))
const savedSettings = ref(null)
const loading = ref(false)
const saving = ref(false)
const loadError = ref('')
const saveError = ref('')
const saveStatus = ref('')
let active = true
let generation = 0
const activeTab = ref('basic')
const providerDraft = reactive(providerSettingsToDraft(emptyProviderSettings()))
const selectedProviderId = ref('')
const savedProviderSettings = ref(null)
const providerLoading = ref(false)
const providerSaving = ref(false)
const providerLoadError = ref('')
const providerSaveError = ref('')
const providerSaveStatus = ref('')
const providerFetchBusy = reactive(Object.fromEntries(PROVIDER_IDS.map(id => [id, false])))
const providerFetchError = reactive(Object.fromEntries(PROVIDER_IDS.map(id => [id, ''])))
const providerFetchStatus = reactive(Object.fromEntries(PROVIDER_IDS.map(id => [id, ''])))
const providerMetadataNote = reactive(Object.fromEntries(PROVIDER_IDS.map(id => [id, ''])))
let providerGeneration = 0

const parsed = computed(() => parseBotSettingsDraft(draft))
const dirty = computed(() => savedSettings.value !== null
  && BOT_SETTINGS_FIELDS.some(key => draft[key] !== savedSettings.value[key].join('\n')))
const busy = computed(() => loading.value || saving.value)
const canSave = computed(() => savedSettings.value !== null && dirty.value && parsed.value.valid && !busy.value)
const whitelistEnabled = computed(() => parsed.value.settings.user_whitelist.length > 0 || parsed.value.settings.group_whitelist.length > 0)
const whitelistTitle = computed(() => dirty.value
  ? whitelistEnabled.value ? '保存后将启用白名单' : '保存后将不限制会话'
  : whitelistEnabled.value ? '白名单已启用' : '当前未限制会话')
const stateText = computed(() => saving.value ? '正在保存设置…'
  : saveStatus.value || (dirty.value ? '有未保存修改，离开此页前请保存。' : '已与服务器设置同步。'))
const current = ticket => active && ticket === generation
const providerCurrent = ticket => active && ticket === providerGeneration

function onTabKeydown(event, currentTab) {
  const nextTab = event.key === 'ArrowRight' || event.key === 'ArrowDown'
    ? currentTab === 'basic' ? 'providers' : 'basic'
    : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
      ? currentTab === 'basic' ? 'providers' : 'basic'
      : event.key === 'Home' ? 'basic'
        : event.key === 'End' ? 'providers' : null
  if (!nextTab) return
  event.preventDefault()
  activeTab.value = nextTab
  document.getElementById(`bot-settings-${nextTab}-tab`)?.focus()
}

function applySettings(settings) {
  const normalized = readBotSettings(settings)
  Object.assign(draft, botSettingsToDraft(normalized))
  savedSettings.value = normalized
}

async function load() {
  if (busy.value) return
  const ticket = ++generation
  loading.value = true
  loadError.value = ''
  try {
    const settings = await props.loadSettings()
    if (current(ticket)) applySettings(settings)
  } catch (error) {
    if (current(ticket) && error?.name !== 'AbortError') loadError.value = error?.message || '加载设置失败，请重试。'
  } finally {
    if (current(ticket)) loading.value = false
  }
}

function applyProviderSettings(settings) {
  const normalized = normalizeProviderSettings(settings)
  const next = providerSettingsToDraft(normalized)
  providerDraft.active_provider = next.active_provider
  providerDraft.active_model = next.active_model
  for (const id of PROVIDER_IDS) Object.assign(providerDraft.providers[id], next.providers[id])
  if (!selectedProviderId.value) {
    const configured = normalized.providers.find(provider => provider.api_key_configured || provider.models.length
      || (provider.id === 'compatible' && (provider.name || provider.source !== 'custom')))?.id
    selectedProviderId.value = normalized.active_provider || configured || 'openai'
  }
  savedProviderSettings.value = normalized
}

const providerDirty = computed(() => savedProviderSettings.value !== null && (
  providerDraft.active_provider !== (savedProviderSettings.value.active_provider || '')
  || providerDraft.active_model !== (savedProviderSettings.value.active_model || '')
  || PROVIDER_IDS.some(id => {
    const draftProvider = providerDraft.providers[id]
    const savedProvider = savedProviderSettings.value.providers.find(provider => provider.id === id)
    return draftProvider.base_url !== savedProvider.base_url
      || (id === 'compatible' && (draftProvider.source !== savedProvider.source || draftProvider.name.trim() !== savedProvider.name))
      || draftProvider.api_key.trim() !== ''
      || draftProvider.clear_api_key
      || JSON.stringify(draftProvider.models) !== JSON.stringify(savedProvider.models)
  })
))
const providerSelected = computed(() => providerDraft.active_provider || '')
const selectedProviderModels = computed(() => providerSelected.value ? providerDraft.providers[providerSelected.value].models : [])
const selectedProviderConfig = computed(() => providerDraft.providers[selectedProviderId.value || 'openai'])
const providerFetchPending = computed(() => PROVIDER_IDS.some(id => providerFetchBusy[id]))
const providerCanSave = computed(() => savedProviderSettings.value !== null && providerDirty.value && !providerSaving.value && !providerLoading.value && !providerFetchPending.value
  && (!providerDraft.active_provider || providerDraft.providers[providerDraft.active_provider].models.some(model => model.id === providerDraft.active_model)))

async function loadProviders() {
  if (!props.loadProviderSettings || providerLoading.value) return
  const ticket = ++providerGeneration
  providerLoading.value = true
  providerLoadError.value = ''
  try {
    const settings = await props.loadProviderSettings()
    if (providerCurrent(ticket)) applyProviderSettings(settings)
  } catch (error) {
    if (providerCurrent(ticket) && error?.name !== 'AbortError') providerLoadError.value = error?.message || '加载供应商设置失败，请重试。'
  } finally {
    if (providerCurrent(ticket)) providerLoading.value = false
  }
}

async function saveProviders() {
  if (!providerCanSave.value || !props.saveProviderSettings) return
  const ticket = ++providerGeneration
  providerSaving.value = true
  providerSaveError.value = ''
  providerSaveStatus.value = ''
  try {
    const saved = await props.saveProviderSettings(providerSettingsPayload(providerDraft))
    if (!providerCurrent(ticket)) return
    applyProviderSettings(saved)
    providerSaveStatus.value = '供应商设置已保存。'
  } catch (error) {
    if (providerCurrent(ticket) && error?.name !== 'AbortError') providerSaveError.value = error?.message || '保存供应商设置失败，请重试。'
  } finally {
    if (providerCurrent(ticket)) providerSaving.value = false
  }
}

function resetProviders() {
  if (!savedProviderSettings.value || providerSaving.value || providerLoading.value || providerFetchPending.value) return
  applyProviderSettings(savedProviderSettings.value)
  providerSaveError.value = ''
  providerSaveStatus.value = ''
  for (const id of PROVIDER_IDS) {
    providerFetchError[id] = ''
    providerFetchStatus[id] = ''
  }
}

async function fetchModels(id) {
  if (!props.fetchProviderModels || providerFetchPending.value) return
  providerFetchBusy[id] = true
  providerFetchError[id] = ''
  providerFetchStatus[id] = ''
  providerMetadataNote[id] = ''
  try {
    const source = providerDraft.providers[id]
    const result = await props.fetchProviderModels({ provider: id, base_url: source.base_url, ...(source.api_key.trim() ? { api_key: source.api_key.trim() } : {}) })
    if (!active) return
    providerDraft.providers[id].models = normalizeProviderModels(result.models)
    providerFetchStatus[id] = providerDraft.providers[id].models.length
      ? `获取到 ${providerDraft.providers[id].models.length} 个模型。`
      : '供应商未返回可用模型。'
    providerMetadataNote[id] = result.metadata_note || '供应商未提供完整能力信息，未知项保持为空。'
    if (providerDraft.active_provider === id && !providerDraft.active_model && providerDraft.providers[id].models[0]) providerDraft.active_model = providerDraft.providers[id].models[0].id
  } catch (error) {
    if (active && error?.name !== 'AbortError') providerFetchError[id] = error?.message || '获取模型失败，请检查地址和密钥后重试。'
  } finally {
    if (active) providerFetchBusy[id] = false
  }
}

function selectProvider(id) {
  providerDraft.active_provider = id
  if (!id || !providerDraft.providers[id]) {
    providerDraft.active_model = ''
    return
  }
  const models = providerDraft.providers[id].models
  if (!models.some(model => model.id === providerDraft.active_model)) providerDraft.active_model = models[0]?.id || ''
}

function selectProviderForEditing(id) {
  if (PROVIDER_IDS.includes(id)) selectedProviderId.value = id
}

function selectCustomProviderSource(sourceId) {
  if (!CUSTOM_PROVIDER_SOURCE_INFO[sourceId]) return
  const provider = providerDraft.providers.compatible
  const previousTitle = CUSTOM_PROVIDER_SOURCE_INFO[provider.source]?.title
  const nextSource = CUSTOM_PROVIDER_SOURCE_INFO[sourceId]
  if (!provider.name || provider.name === previousTitle) provider.name = nextSource.title
  provider.source = sourceId
}

function providerTitle(id) {
  if (id === 'compatible') return providerDraft.providers.compatible.name || CUSTOM_PROVIDER_SOURCE_INFO[providerDraft.providers.compatible.source]?.title || PROVIDER_INFO[id].title
  return PROVIDER_INFO[id].title
}

async function save() {
  if (!canSave.value) return
  const ticket = ++generation
  saving.value = true
  saveError.value = ''
  saveStatus.value = ''
  try {
    const settings = await props.saveSettings(parsed.value.settings)
    if (!current(ticket)) return
    applySettings(settings)
    saveStatus.value = '设置已保存，刷新或服务重启后仍保留。'
  } catch (error) {
    if (current(ticket) && error?.name !== 'AbortError') saveError.value = error?.message || '保存设置失败，请重试。'
  } finally {
    if (current(ticket)) saving.value = false
  }
}

function resetChanges() {
  if (!savedSettings.value || busy.value) return
  applySettings(savedSettings.value)
  saveError.value = ''
  saveStatus.value = ''
}

watch(() => BOT_SETTINGS_FIELDS.map(key => draft[key]), () => {
  saveError.value = ''
  saveStatus.value = ''
}, { flush: 'sync' })
watch(() => [activeTab.value, providerDraft.active_provider, providerDraft.active_model, ...PROVIDER_IDS.flatMap(id => [providerDraft.providers[id].base_url, providerDraft.providers[id].api_key, providerDraft.providers[id].clear_api_key, ...(id === 'compatible' ? [providerDraft.providers[id].source, providerDraft.providers[id].name] : []), JSON.stringify(providerDraft.providers[id].models)])], () => {
  providerSaveError.value = ''
  providerSaveStatus.value = ''
}, { flush: 'sync' })
watch(activeTab, tab => { if (tab === 'providers' && !savedProviderSettings.value && !providerLoading.value) loadProviders() })
onMounted(load)
onBeforeUnmount(() => { active = false; generation += 1 })
</script>

<template>
  <div class="bot-settings" aria-label="机器人回复设置">
    <nav class="bot-settings-tabs" role="tablist" aria-label="设置分类">
      <button id="bot-settings-basic-tab" type="button" role="tab" aria-controls="bot-settings-basic-panel" class="bot-settings-tab" :class="{ 'is-active': activeTab === 'basic' }" :aria-selected="activeTab === 'basic'" :tabindex="activeTab === 'basic' ? 0 : -1" @click="activeTab = 'basic'" @keydown="onTabKeydown($event, 'basic')">基础设置</button>
      <button id="bot-settings-providers-tab" type="button" role="tab" aria-controls="bot-settings-providers-panel" class="bot-settings-tab" :class="{ 'is-active': activeTab === 'providers' }" :aria-selected="activeTab === 'providers'" :tabindex="activeTab === 'providers' ? 0 : -1" @click="activeTab = 'providers'" @keydown="onTabKeydown($event, 'providers')">供应商</button>
    </nav>

    <section v-if="activeTab === 'basic'" id="bot-settings-basic-panel" class="bot-settings-tab-panel" role="tabpanel" aria-labelledby="bot-settings-basic-tab" tabindex="0">
    <div class="bot-settings-notice">
      <strong>设置回复范围</strong>
      <p>这些规则控制通过本网关发出的回复，不会自动生成回复。设置保存在服务端，保存后刷新或服务重启仍会保留。</p>
    </div>

    <div v-if="loading" class="bot-settings-state" role="status" aria-live="polite">正在加载机器人设置…</div>
    <div v-else-if="loadError" class="bot-settings-state bot-settings-load-error" role="alert">
      <p>{{ loadError }}</p>
      <button id="bot-settings-retry" type="button" class="bot-settings-secondary" @click="load">重新加载</button>
    </div>

    <form v-else-if="savedSettings" class="bot-settings-form" :aria-busy="saving" @submit.prevent="save">
      <div class="bot-settings-fields">
        <section v-for="field in fields" :key="field.key" class="bot-settings-card" :class="{ 'bot-settings-commands': field.key === 'trigger_commands' }">
          <div class="bot-settings-card-heading">
            <label :for="`bot-settings-${field.key}`">{{ field.title }}</label>
            <span class="bot-settings-count" :class="{ 'is-invalid': parsed.errors[field.key] }">{{ parsed.settings[field.key].length }} / {{ field.limit }} {{ field.label }}</span>
          </div>
          <p :id="`bot-settings-${field.key}-hint`" class="bot-settings-hint">{{ field.hint }}</p>
          <textarea
            :id="`bot-settings-${field.key}`"
            :name="field.key"
            :value="draft[field.key]"
            :placeholder="field.placeholder"
            :rows="field.key === 'trigger_commands' ? 4 : 6"
            :disabled="busy"
            :aria-invalid="Boolean(parsed.errors[field.key])"
            :aria-describedby="`bot-settings-${field.key}-hint${parsed.errors[field.key] ? ` bot-settings-${field.key}-error` : ''}`"
            autocomplete="off"
            :spellcheck="false"
            @input="draft[field.key] = $event.target.value"
          />
          <p v-if="parsed.errors[field.key]" :id="`bot-settings-${field.key}-error`" class="bot-settings-field-error" role="alert">{{ parsed.errors[field.key] }}</p>
        </section>
      </div>

      <div class="bot-settings-whitelist-note" :class="{ 'is-enabled': whitelistEnabled }">
        <strong>{{ whitelistTitle }}</strong>
        <p>两个白名单都为空时，不限制会话。任意一个填写后，私聊只允许用户白名单，群聊只允许群白名单；留空的那一类会话不回复。</p>
        <span>计数按去除空行、首尾空白和重复项后的非空条目计算，保存时会统一整理。</span>
      </div>

      <p v-if="saveError" class="bot-settings-save-error" role="alert">{{ saveError }}</p>
      <div class="bot-settings-actions">
        <p id="bot-settings-status" class="bot-settings-status" :class="{ 'is-dirty': dirty, 'is-success': saveStatus }" role="status" aria-live="polite">{{ stateText }}</p>
        <div>
          <button id="bot-settings-reset" type="button" class="bot-settings-secondary" :disabled="!dirty || busy" @click="resetChanges">撤销修改</button>
          <button id="bot-settings-save" type="submit" class="bot-settings-primary" :disabled="!canSave">{{ saving ? '正在保存…' : '保存设置' }}</button>
        </div>
      </div>
    </form>

    <details class="bot-settings-integration-note">
      <summary>回复逻辑接入说明</summary>
      <p>本页只保存回复规则，不包含自动回复引擎。启用任意规则后，发送回复时需使用真实收到消息对应的 event_id，供网关检查触发指令和会话范围。</p>
    </details>
    </section>

    <section v-else id="bot-settings-providers-panel" class="bot-settings-tab-panel" role="tabpanel" aria-labelledby="bot-settings-providers-tab" tabindex="0">
      <div class="bot-settings-notice bot-settings-provider-notice">
        <strong>配置模型供应商</strong>
        <p>支持 OpenAI、Claude 和 OpenAI 兼容格式的第三方供应商。API 密钥只用于保存或获取模型，不会回显、写入浏览器存储或随读取接口返回。本页保存供应商和模型配置，不会发起模型对话调用。</p>
      </div>

      <div v-if="providerLoading" class="bot-settings-state" role="status" aria-live="polite">正在加载供应商设置…</div>
      <div v-else-if="providerLoadError" class="bot-settings-state bot-settings-load-error" role="alert">
        <p>{{ providerLoadError }}</p>
        <button id="bot-settings-provider-retry" type="button" class="bot-settings-secondary" @click="loadProviders">重新加载</button>
      </div>

      <form v-else-if="savedProviderSettings" class="bot-settings-provider-form" :aria-busy="providerSaving || providerFetchPending" @submit.prevent="saveProviders">
        <section class="bot-settings-card bot-settings-active-provider">
          <div class="bot-settings-card-heading"><strong>当前模型配置</strong><span class="bot-settings-count">选中的供应商与模型</span></div>
          <div class="bot-settings-active-grid">
            <label for="bot-settings-active-provider">当前供应商
              <select id="bot-settings-active-provider" v-model="providerDraft.active_provider" :disabled="providerSaving || providerFetchPending" @change="selectProvider(providerDraft.active_provider)">
                <option value="">暂不启用供应商</option>
                <option v-for="id in PROVIDER_IDS" :key="id" :value="id">{{ providerTitle(id) }}</option>
              </select>
            </label>
            <label for="bot-settings-active-model">当前模型
              <select id="bot-settings-active-model" v-model="providerDraft.active_model" :disabled="providerSaving || providerFetchPending || !providerSelected">
                <option value="">请选择模型</option>
                <option v-for="model in selectedProviderModels" :key="model.id" :value="model.id">{{ model.display_name }}（{{ model.id }}）</option>
              </select>
            </label>
          </div>
          <p class="bot-settings-hint">只有同时选择供应商和模型后才能保存启用状态；供应商配置本身可以先获取模型再保存。</p>
        </section>

        <div class="bot-settings-provider-layout">
          <nav class="bot-settings-provider-selector" aria-label="选择供应商来源">
            <button v-for="id in PROVIDER_IDS" :id="`bot-settings-provider-choice-${id}`" :key="id" type="button" class="bot-settings-provider-choice" :class="{ 'is-selected': selectedProviderId === id }" :aria-pressed="selectedProviderId === id" :disabled="providerSaving || providerFetchPending" @click="selectProviderForEditing(id)">
              <span class="bot-settings-provider-choice-heading"><strong>{{ providerTitle(id) }}</strong><span v-if="providerDraft.active_provider === id" class="bot-settings-current-badge">当前使用</span></span>
              <span class="bot-settings-provider-choice-meta">{{ providerDraft.providers[id].api_key_configured ? '密钥已保存' : '未配置密钥' }} · {{ providerDraft.providers[id].models.length }} 个模型</span>
            </button>
          </nav>

          <section class="bot-settings-card bot-settings-provider-card" :aria-label="`${providerTitle(selectedProviderId || 'openai')} 配置`">
            <div class="bot-settings-provider-heading">
              <div><h3>{{ providerTitle(selectedProviderId || 'openai') }}</h3><p>{{ selectedProviderId === 'compatible' ? CUSTOM_PROVIDER_SOURCE_INFO[selectedProviderConfig.source]?.description : PROVIDER_INFO[selectedProviderId || 'openai'].description }}</p></div>
              <span class="bot-settings-provider-state" :class="{ 'is-configured': selectedProviderConfig.api_key_configured }">{{ selectedProviderConfig.api_key_configured ? '已配置密钥' : '未配置密钥' }}</span>
            </div>

            <template v-if="selectedProviderId === 'compatible'">
              <span class="bot-settings-field-label">供应商来源</span>
              <div class="bot-settings-source-options" role="group" aria-label="选择自定义供应商来源">
                <button v-for="source in CUSTOM_PROVIDER_SOURCES" :key="source.id" :id="`bot-settings-provider-source-${source.id}`" type="button" class="bot-settings-source-option" :class="{ 'is-selected': selectedProviderConfig.source === source.id }" :aria-pressed="selectedProviderConfig.source === source.id" :disabled="providerSaving || providerFetchPending" @click="selectCustomProviderSource(source.id)">{{ source.title }}</button>
              </div>
              <label for="bot-settings-provider-compatible-name">供应商名称</label>
              <input id="bot-settings-provider-compatible-name" v-model="selectedProviderConfig.name" maxlength="80" placeholder="例如：我的 NewAPI" :disabled="providerSaving || providerFetchPending" autocomplete="organization" spellcheck="false" />
            </template>

            <label :for="`bot-settings-provider-${selectedProviderId || 'openai'}-url`">API 地址</label>
            <input :id="`bot-settings-provider-${selectedProviderId || 'openai'}-url`" v-model="selectedProviderConfig.base_url" :readonly="selectedProviderId !== 'compatible'" :placeholder="selectedProviderId === 'compatible' ? '例如 https://api.example.com/v1' : PROVIDER_INFO[selectedProviderId || 'openai'].baseUrl" :disabled="providerSaving || providerFetchPending" autocomplete="url" spellcheck="false" />
            <p class="bot-settings-hint">{{ selectedProviderId === 'compatible' ? '请使用供应商提供的 OpenAI 兼容 API 地址；HTTPS 为首选，本地或私有网络服务可使用 HTTP。' : '官方 API 地址固定。' }}</p>
            <label :for="`bot-settings-provider-${selectedProviderId || 'openai'}-key`">API Key</label>
            <input :id="`bot-settings-provider-${selectedProviderId || 'openai'}-key`" v-model="selectedProviderConfig.api_key" type="password" placeholder="留空表示保持已保存的密钥" :disabled="providerSaving || providerFetchPending" autocomplete="off" spellcheck="false" @input="selectedProviderConfig.clear_api_key = false" />
            <label class="bot-settings-clear-key"><input v-model="selectedProviderConfig.clear_api_key" type="checkbox" :disabled="providerSaving || providerFetchPending || !selectedProviderConfig.api_key_configured" />清除已保存密钥</label>
            <div class="bot-settings-model-heading"><strong>模型列表</strong><button :id="`bot-settings-provider-${selectedProviderId || 'openai'}-fetch`" type="button" class="bot-settings-secondary" :disabled="providerSaving || providerFetchPending" @click="fetchModels(selectedProviderId || 'openai')">{{ providerFetchBusy[selectedProviderId || 'openai'] ? '获取中…' : '获取模型' }}</button></div>
            <p v-if="providerFetchError[selectedProviderId || 'openai']" class="bot-settings-field-error" role="alert">{{ providerFetchError[selectedProviderId || 'openai'] }}</p>
            <p v-if="providerFetchStatus[selectedProviderId || 'openai']" class="bot-settings-provider-note" role="status" aria-live="polite">{{ providerFetchStatus[selectedProviderId || 'openai'] }}</p>
            <p v-if="providerMetadataNote[selectedProviderId || 'openai']" class="bot-settings-provider-note">{{ providerMetadataNote[selectedProviderId || 'openai'] }}</p>
            <div v-if="selectedProviderConfig.models.length" class="bot-settings-model-list">
              <label v-for="model in selectedProviderConfig.models" :key="model.id" class="bot-settings-model-row" :class="{ 'is-selected': providerDraft.active_provider === selectedProviderId && providerDraft.active_model === model.id }">
                <input type="radio" :name="`active-model-${selectedProviderId}`" :checked="providerDraft.active_provider === selectedProviderId && providerDraft.active_model === model.id" :disabled="providerSaving || providerFetchPending" @change="selectProvider(selectedProviderId); providerDraft.active_model = model.id" />
                <span class="bot-settings-model-main"><strong>{{ model.display_name }}</strong><code>{{ model.id }}</code></span>
                <span class="bot-settings-model-capabilities"><span>{{ model.context_window ? `${(model.context_window / 1000000).toFixed(model.context_window >= 1000000 ? 1 : 2)}M 上下文` : '上下文未知' }}</span><span v-if="model.max_input_tokens">{{ (model.max_input_tokens / 1000000).toFixed(model.max_input_tokens >= 1000000 ? 1 : 2) }}M 最大输入</span><span>{{ model.thinking === null ? '思考未知' : model.thinking ? '可思考' : '不可思考' }}</span><span>{{ model.vision === null ? '识图未知' : model.vision ? '可识图' : '不可识图' }}</span></span>
              </label>
            </div>
            <p v-else class="bot-settings-empty-models">尚未获取模型。获取后会展示供应商返回的上下文和能力信息，未知项不会猜测。</p>
          </section>
        </div>

        <p v-if="providerSaveError" class="bot-settings-save-error" role="alert">{{ providerSaveError }}</p>
        <div class="bot-settings-actions">
          <p id="bot-settings-provider-status" class="bot-settings-status" :class="{ 'is-dirty': providerDirty, 'is-success': providerSaveStatus }" role="status" aria-live="polite">{{ providerSaving ? '正在保存供应商设置…' : providerSaveStatus || (providerDirty ? '有未保存修改。' : '已与服务器设置同步。') }}</p>
          <div><button id="bot-settings-provider-reset" type="button" class="bot-settings-secondary" :disabled="!providerDirty || providerSaving || providerFetchPending" @click="resetProviders">撤销修改</button><button id="bot-settings-provider-save" type="submit" class="bot-settings-primary" :disabled="!providerCanSave">{{ providerSaving ? '正在保存…' : '保存供应商设置' }}</button></div>
        </div>
      </form>
    </section>
  </div>
</template>

<style scoped>
.bot-settings { display: grid; gap: 20px; min-width: 0; }
.bot-settings-tab-panel { display: grid; gap: 20px; min-width: 0; }
.bot-settings-tabs { display: flex; gap: 4px; padding: 4px; border: 1px solid var(--color-border); border-radius: 10px; background: var(--color-surface-muted); width: fit-content; max-width: 100%; }
.bot-settings-tab { border: 0; border-radius: 7px; padding: 9px 20px; background: var(--color-transparent); color: var(--color-text-secondary); font: inherit; font-size: 12px; cursor: pointer; }
.bot-settings-tab:hover { background: var(--color-surface-hover); color: var(--color-text); }
.bot-settings-tab.is-active { background: var(--color-surface); color: var(--color-accent); box-shadow: 0 1px 3px var(--color-shadow); font-weight: 600; }
.bot-settings-notice { padding: 18px 21px; border: 1px solid var(--color-accent-border); border-radius: 11px; background: var(--color-accent-soft); color: var(--color-text-secondary); }
.bot-settings-notice strong { color: var(--color-text); font-size: 14px; font-weight: 600; }
.bot-settings-notice p { margin: 7px 0 0; font-size: 12px; line-height: 1.85; }
.bot-settings-state { display: grid; justify-items: center; gap: 13px; padding: 36px 20px; border: 1px solid var(--color-border); border-radius: 12px; background: var(--color-surface); color: var(--color-text-secondary); font-size: 13px; text-align: center; }
.bot-settings-state p { margin: 0; line-height: 1.8; overflow-wrap: anywhere; }
.bot-settings-load-error { color: var(--color-danger); }
.bot-settings-form { min-width: 0; }
.bot-settings-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; }
.bot-settings-card { min-width: 0; padding: 23px; border: 1px solid var(--color-border); border-radius: 12px; background: var(--color-surface); }
.bot-settings-commands { grid-column: 1 / -1; }
.bot-settings-card-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.bot-settings-card-heading label { color: var(--color-text); font-size: 14px; font-weight: 600; }
.bot-settings-count { flex-shrink: 0; color: var(--color-text-muted); font-size: 10px; }
.bot-settings-count.is-invalid { color: var(--color-danger); }
.bot-settings-hint { min-height: 40px; margin: 10px 0 12px; color: var(--color-text-secondary); font-size: 11px; line-height: 1.85; }
.bot-settings-commands .bot-settings-hint { min-height: 0; }
.bot-settings-card textarea { display: block; width: 100%; min-width: 0; max-width: 100%; box-sizing: border-box; resize: vertical; min-height: 100px; padding: 12px; border: 1px solid var(--color-border-strong); border-radius: 7px; background: var(--color-surface-muted); color: var(--color-text); font: 12px/1.8 ui-monospace, Consolas, monospace; outline: none; }
.bot-settings-card textarea::placeholder { color: var(--color-text-faint); }
.bot-settings-card textarea:focus { border-color: var(--color-focus); box-shadow: 0 0 0 2px var(--color-accent-soft); }
.bot-settings-card textarea[aria-invalid="true"] { border-color: var(--color-danger); }
.bot-settings-card textarea:disabled { opacity: .65; cursor: wait; }
.bot-settings-field-error { margin: 8px 0 0; color: var(--color-danger); font-size: 11px; line-height: 1.8; }
.bot-settings-whitelist-note { margin-top: 20px; padding: 17px 20px; border-left: 3px solid var(--color-border-strong); border-radius: 0 7px 7px 0; background: var(--color-surface-muted); color: var(--color-text-secondary); font-size: 11px; line-height: 1.85; }
.bot-settings-whitelist-note.is-enabled { border-left-color: var(--color-accent); }
.bot-settings-whitelist-note strong { color: var(--color-text); font-size: 12px; font-weight: 500; }
.bot-settings-whitelist-note p { margin: 6px 0; }
.bot-settings-whitelist-note span { color: var(--color-text-muted); }
.bot-settings-save-error { margin: 18px 0 0; color: var(--color-danger); font-size: 12px; line-height: 1.85; overflow-wrap: anywhere; }
.bot-settings-actions { display: flex; align-items: center; justify-content: space-between; gap: 15px; margin-top: 20px; padding: 18px 20px; border: 1px solid var(--color-border); border-radius: 10px; background: var(--color-surface); }
.bot-settings-status { margin: 0; color: var(--color-text-muted); font-size: 11px; line-height: 1.8; overflow-wrap: anywhere; }
.bot-settings-status.is-dirty { color: var(--color-warning); }
.bot-settings-status.is-success { color: var(--color-success); }
.bot-settings-actions > div { display: flex; flex-shrink: 0; gap: 9px; }
.bot-settings-primary, .bot-settings-secondary { padding: 9px 17px; border: 1px solid var(--color-border-strong); border-radius: 7px; background: var(--color-surface); color: var(--color-text-secondary); font: inherit; font-size: 12px; line-height: 1.5; cursor: pointer; white-space: nowrap; }
.bot-settings-primary { border-color: var(--color-accent-border); background: var(--color-accent); color: var(--color-on-accent); }
.bot-settings-primary:hover:not(:disabled) { background: var(--color-accent-hover); }
.bot-settings-secondary:hover:not(:disabled) { background: var(--color-surface-hover); }
.bot-settings-primary:disabled, .bot-settings-secondary:disabled { opacity: .5; cursor: not-allowed; }
.bot-settings button:focus-visible, .bot-settings summary:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 3px; }
.bot-settings-tab-panel:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 3px; border-radius: 8px; }
.bot-settings-integration-note { padding: 16px 20px; border: 1px solid var(--color-border); border-radius: 9px; background: var(--color-surface); color: var(--color-text-secondary); font-size: 12px; }
.bot-settings-integration-note summary { cursor: pointer; }
.bot-settings-integration-note p { margin: 10px 0 0; font-size: 11px; line-height: 1.9; overflow-wrap: anywhere; }
.bot-settings-provider-form { display: grid; gap: 20px; min-width: 0; }
.bot-settings-active-provider { display: grid; gap: 12px; }
.bot-settings-active-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px; }
.bot-settings-active-grid > label { display: grid; gap: 8px; color: var(--color-text-secondary); font-size: 11px; }
.bot-settings-active-grid select, .bot-settings-provider-card input:not([type="checkbox"]), .bot-settings-provider-card select { box-sizing: border-box; width: 100%; min-width: 0; padding: 10px 12px; border: 1px solid var(--color-border-strong); border-radius: 7px; background: var(--color-surface-muted); color: var(--color-text); font: inherit; font-size: 12px; outline: none; }
.bot-settings-active-grid select:focus, .bot-settings-provider-card input:focus { border-color: var(--color-focus); box-shadow: 0 0 0 2px var(--color-accent-soft); }
.bot-settings-active-grid select:disabled, .bot-settings-provider-card input:disabled { opacity: .65; cursor: wait; }
.bot-settings-provider-layout { display: grid; grid-template-columns: minmax(190px, 0.32fr) minmax(0, 1fr); align-items: start; gap: 16px; min-width: 0; }
.bot-settings-provider-selector { display: grid; gap: 8px; min-width: 0; }
.bot-settings-provider-choice { display: grid; gap: 6px; width: 100%; min-width: 0; padding: 13px 14px; border: 1px solid var(--color-border); border-radius: 9px; background: var(--color-surface); color: var(--color-text-secondary); text-align: left; font: inherit; cursor: pointer; }
.bot-settings-provider-choice:hover:not(:disabled) { border-color: var(--color-border-strong); background: var(--color-surface-hover); color: var(--color-text); }
.bot-settings-provider-choice.is-selected { border-color: var(--color-accent-border); background: var(--color-accent-soft); color: var(--color-text); box-shadow: inset 3px 0 var(--color-accent); }
.bot-settings-provider-choice:disabled { opacity: .65; cursor: wait; }
.bot-settings-provider-choice-heading { display: flex; align-items: center; justify-content: space-between; gap: 7px; min-width: 0; }
.bot-settings-provider-choice-heading strong { overflow-wrap: anywhere; font-size: 12px; }
.bot-settings-provider-choice-meta { color: var(--color-text-muted); font-size: 10px; }
.bot-settings-current-badge { flex-shrink: 0; padding: 3px 6px; border-radius: 999px; background: var(--color-surface); color: var(--color-accent); font-size: 9px; }
.bot-settings-provider-card { display: grid; align-content: start; gap: 9px; min-width: 0; padding: 20px; }
.bot-settings-provider-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; min-height: 48px; }
.bot-settings-provider-heading h3 { margin: 0; color: var(--color-text); font-size: 14px; }
.bot-settings-provider-heading p { margin: 5px 0 0; color: var(--color-text-secondary); font-size: 11px; line-height: 1.7; }
.bot-settings-provider-state { flex-shrink: 0; padding: 4px 7px; border-radius: 999px; background: var(--color-surface-muted); color: var(--color-text-muted); font-size: 10px; }
.bot-settings-provider-state.is-configured { background: var(--color-accent-soft); color: var(--color-accent); }
.bot-settings-provider-card > label:not(.bot-settings-clear-key), .bot-settings-field-label { margin-top: 5px; color: var(--color-text-secondary); font-size: 11px; }
.bot-settings-source-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; }
.bot-settings-source-option { min-width: 0; padding: 9px 10px; border: 1px solid var(--color-border); border-radius: 7px; background: var(--color-surface-muted); color: var(--color-text-secondary); font: inherit; font-size: 11px; cursor: pointer; }
.bot-settings-source-option:hover:not(:disabled) { border-color: var(--color-border-strong); color: var(--color-text); }
.bot-settings-source-option.is-selected { border-color: var(--color-accent-border); background: var(--color-accent-soft); color: var(--color-accent); font-weight: 600; }
.bot-settings-source-option:disabled { opacity: .65; cursor: wait; }
.bot-settings-clear-key { display: flex; align-items: center; gap: 7px; color: var(--color-text-muted); font-size: 11px; cursor: pointer; }
.bot-settings-clear-key input { accent-color: var(--color-accent); }
.bot-settings-model-heading { display: flex; align-items: center; justify-content: space-between; gap: 9px; margin-top: 9px; color: var(--color-text); font-size: 12px; }
.bot-settings-model-heading button { padding: 6px 10px; font-size: 11px; }
.bot-settings-provider-note { margin: 0; color: var(--color-text-muted); font-size: 10px; line-height: 1.7; }
.bot-settings-model-list { display: grid; gap: 7px; max-height: 260px; overflow-y: auto; padding-right: 2px; }
.bot-settings-model-row { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px; padding: 10px; border: 1px solid var(--color-border); border-radius: 7px; background: var(--color-surface-muted); cursor: pointer; }
.bot-settings-model-row.is-selected { border-color: var(--color-accent-border); background: var(--color-accent-soft); }
.bot-settings-model-row input { margin-top: 3px; accent-color: var(--color-accent); }
.bot-settings-model-main { display: grid; min-width: 0; gap: 3px; }
.bot-settings-model-main strong { color: var(--color-text); font-size: 11px; overflow-wrap: anywhere; }
.bot-settings-model-main code { color: var(--color-text-muted); font: 10px/1.5 ui-monospace, Consolas, monospace; overflow-wrap: anywhere; }
.bot-settings-model-capabilities { grid-column: 2; display: flex; flex-wrap: wrap; gap: 5px; color: var(--color-text-secondary); font-size: 10px; line-height: 1.5; }
.bot-settings-model-capabilities span { padding: 2px 5px; border-radius: 4px; background: var(--color-surface); }
.bot-settings-empty-models { margin: 2px 0 0; color: var(--color-text-muted); font-size: 11px; line-height: 1.7; }
@media (min-width: 761px) and (max-width: 1000px) {
  .bot-settings-source-options { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .bot-settings-source-option:last-child { grid-column: 1 / -1; }
}
@media (max-width: 760px) {
  .bot-settings { gap: 16px; }
  .bot-settings-tabs { width: 100%; }
  .bot-settings-tab { flex: 1; }
  .bot-settings-notice { padding: 16px; }
  .bot-settings-fields { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .bot-settings-card { padding: 19px 16px; }
  .bot-settings-hint { min-height: 0; }
  .bot-settings-whitelist-note { padding: 14px 16px; margin-top: 16px; }
  .bot-settings-actions { flex-direction: column; align-items: stretch; padding: 16px; }
  .bot-settings-actions > div { justify-content: flex-end; flex-wrap: wrap; }
  .bot-settings-integration-note { padding: 16px; }
  .bot-settings-active-grid, .bot-settings-provider-layout { grid-template-columns: minmax(0, 1fr); }
  .bot-settings-provider-selector { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .bot-settings-provider-choice { padding: 11px; }
  .bot-settings-provider-card { padding: 17px 15px; }
  .bot-settings-source-options { grid-template-columns: minmax(0, 1fr); }
}
</style>
