<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import AppSelect from './AppSelect.vue'
import ConnectionGuide from './ConnectionGuide.vue'
import { loadProviderCatalog } from '../utils/provider-catalog.js'
import { BOT_SETTINGS_TABS } from '../utils/navigation.js'
import { BOT_SETTINGS_FIELDS, botSettingsToDraft, parseBotSettingsDraft, readBotSettings } from '../utils/bot-settings.js'
import { CUSTOM_PROVIDER_SOURCES, CUSTOM_PROVIDER_SOURCE_INFO, PROVIDER_IDS, PROVIDER_INFO, PROVIDER_PROTOCOLS, PROVIDER_AUTH_TYPES, PROVIDER_SECRET_FIELDS, providerProtocol, providerAuthType, emptyProviderSettings, normalizeProviderModels, normalizeProviderSettings, providerSettingsPayload, providerSettingsToDraft } from '../utils/provider-settings.js'

const props = defineProps({
  loadSettings: { type: Function, required: true },
  saveSettings: { type: Function, required: true },
  loadProviderSettings: { type: Function, default: null },
  saveProviderSettings: { type: Function, default: null },
  fetchProviderModels: { type: Function, default: null },
  initialTab: { type: String, default: 'basic' },
  gatewayStatus: { type: Object, default: null },
})
const emit = defineEmits(['tab-change'])

const fields = [
  { key: 'trigger_commands', title: '群聊唤醒词', label: '唤醒词', limit: 32, placeholder: '例如 小助手 或 /help，每行一个', hint: '仅群聊需要以唤醒词开头，后接空白或消息结束；私聊无需唤醒词。最多 32 个，每个最多 32 个字。留空时不限制群聊唤醒词。' },
  { key: 'user_whitelist', title: '用户白名单', label: '用户', limit: 500, placeholder: '每行输入一个 QQ 号', hint: '只用于私聊。最多 500 个不带前导零的正整数号码，每个最多 20 位。' },
  { key: 'group_whitelist', title: '群白名单', label: '群聊', limit: 500, placeholder: '每行输入一个群号', hint: '只用于群聊。群聊仅检查群白名单，不额外限制发言者的用户白名单。' },
]
const draft = reactive(Object.fromEntries(BOT_SETTINGS_FIELDS.map(key => [key, ''])))
const autoReplyEnabled = ref(false)
const savedSettings = ref(null)
const loading = ref(false)
const saving = ref(false)
const loadError = ref('')
const saveError = ref('')
const saveStatus = ref('')
let active = true
let generation = 0
const activeTab = ref(BOT_SETTINGS_TABS.includes(props.initialTab) ? props.initialTab : 'basic')
const basicSection = ref('auto-reply')
const providerSection = ref('current')
const connectionSection = ref('guide')
const contentPanel = ref(null)
const basicSections = [
  { id: 'auto-reply', title: '自动回复', description: '管理私聊自动回复与启用条件。' },
  ...fields.map(field => ({ id: field.key, title: field.title, description: { trigger_commands: '设置群聊消息的触发词，私聊直接对话即可。', user_whitelist: '管理允许机器人回复的私聊用户。', group_whitelist: '管理允许机器人回复的群聊。' }[field.key] })),
]
const providerSections = [
  { id: 'current', title: '当前模型', description: '选择用于私聊自动回复的供应商和模型。' },
  { id: 'catalog', title: '添加供应商', description: '从完整目录选择模板，或创建自定义配置。' },
]
const connectionSections = [
  { id: 'guide', title: '接入教程', description: '在 NapCat 中新增反向 WebSocket，完成 OneBot 11 接入。' },
  { id: 'config', title: '生成配置', description: '生成连接地址和访问 Token，复制到 NapCat 网络配置。' },
  { id: 'advanced', title: '连接参数', description: '查看连接参数，以及与已有 NapCat 配置合并的注意事项。' },
]
const currentSection = computed(() => activeTab.value === 'basic'
  ? basicSections.find(section => section.id === basicSection.value)
  : activeTab.value === 'connection'
    ? connectionSections.find(section => section.id === connectionSection.value)
    : providerSection.value === 'editor'
      ? { title: providerTitle(selectedProviderId.value || 'openai'), description: '编辑服务地址、凭据和模型列表，保存后生效。' }
      : providerSections.find(section => section.id === providerSection.value))
const providerDraft = reactive(providerSettingsToDraft(emptyProviderSettings()))
const selectedProviderId = ref('')
const catalogPresetId = ref('')
const catalogCategory = ref('all')
const manualModelId = ref('')
const modelQuery = ref('')
const deleteProviderId = ref('')
const catalogEntries = shallowRef([])
const catalogById = computed(() => new Map(catalogEntries.value.map(entry => [entry.id, entry])))
const catalogEntry = computed(() => catalogById.value.get(catalogPresetId.value))
const catalogCategoryOptions = [
  { value: 'all', label: '全部供应商' }, { value: 'cn_official', label: '国内官方' },
  { value: 'official', label: '官方 / 国际服务' }, { value: 'aggregator', label: '聚合与中转' },
  { value: 'local', label: '本地服务' }, { value: 'custom', label: '自定义模板' },
  { value: 'third_party', label: '第三方服务' }, { value: 'cloud_provider', label: '云平台' },
  { value: 'omo', label: 'Oh My OpenCode' }, { value: 'omo-slim', label: 'Oh My OpenCode Slim' },
]
const catalogOptions = computed(() => catalogEntries.value.filter(entry => catalogCategory.value === 'all' || entry.category === catalogCategory.value)
  .map(entry => ({ value: entry.id, label: `${entry.name} · ${protocolTitle(entry.protocol)}`, description: [entry.plan, entry.region, entry.base_url || '地址按模板填写'].filter(Boolean).join(' · ') })))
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
  && (autoReplyEnabled.value !== savedSettings.value.auto_reply_enabled
    || BOT_SETTINGS_FIELDS.some(key => draft[key] !== savedSettings.value[key].join('\n'))))
const rulesDirty = computed(() => savedSettings.value !== null
  && BOT_SETTINGS_FIELDS.some(key => draft[key] !== savedSettings.value[key].join('\n')))
const busy = computed(() => loading.value || saving.value)
const canSave = computed(() => savedSettings.value !== null && dirty.value && parsed.value.valid && !busy.value)
const whitelistEnabled = computed(() => parsed.value.settings.user_whitelist.length > 0 || parsed.value.settings.group_whitelist.length > 0)
const whitelistTitle = computed(() => rulesDirty.value
  ? whitelistEnabled.value ? '保存后将启用白名单' : '保存后将不限制会话'
  : whitelistEnabled.value ? '白名单已启用' : '当前未限制会话')
const stateText = computed(() => saving.value ? '正在保存设置…'
  : saveStatus.value || (dirty.value ? '有未保存修改，离开此页前请保存。' : '已与服务器设置同步。'))
const current = ticket => active && ticket === generation
const providerCurrent = ticket => active && ticket === providerGeneration

function onTabKeydown(event, currentTab) {
  const currentIndex = BOT_SETTINGS_TABS.indexOf(currentTab)
  const nextTab = event.key === 'ArrowRight' || event.key === 'ArrowDown'
    ? BOT_SETTINGS_TABS[(currentIndex + 1) % BOT_SETTINGS_TABS.length]
    : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
      ? BOT_SETTINGS_TABS[(currentIndex + BOT_SETTINGS_TABS.length - 1) % BOT_SETTINGS_TABS.length]
      : event.key === 'Home' ? 'basic'
        : event.key === 'End' ? 'connection' : null
  if (!nextTab) return
  event.preventDefault()
  activeTab.value = nextTab
  document.getElementById(`bot-settings-${nextTab}-tab`)?.focus()
}

function applySettings(settings) {
  const normalized = readBotSettings(settings)
  Object.assign(draft, botSettingsToDraft(normalized))
  autoReplyEnabled.value = normalized.auto_reply_enabled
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
  providerDraft.providers = next.providers
  if (!selectedProviderId.value || !next.providers[selectedProviderId.value]) {
    const configured = normalized.providers.find(provider => provider.api_key_configured || provider.models.length
      || (provider.id === 'compatible' && (provider.name || provider.source !== 'custom')))?.id
    selectedProviderId.value = normalized.active_provider || configured || 'openai'
  }
  savedProviderSettings.value = normalized
}

const providerDirty = computed(() => savedProviderSettings.value !== null && (
  providerDraft.active_provider !== (savedProviderSettings.value.active_provider || '')
  || providerDraft.active_model !== (savedProviderSettings.value.active_model || '')
  || Object.keys(providerDraft.providers).length !== savedProviderSettings.value.providers.length
  || Object.keys(providerDraft.providers).some(id => {
    const draftProvider = providerDraft.providers[id]
    const savedProvider = savedProviderSettings.value.providers.find(provider => provider.id === id)
    if (!savedProvider) return true
    const { api_key, clear_api_key, secrets, additional_secrets, clear_secrets, ...draftConfig } = draftProvider
    const { id: savedId, ...savedConfig } = savedProvider
    return JSON.stringify(draftConfig) !== JSON.stringify(savedConfig)
      || draftProvider.api_key.trim() !== ''
      || draftProvider.clear_api_key
      || Object.values(draftProvider.secrets || {}).some(Boolean) || draftProvider.clear_secrets?.length
      || Object.values(draftProvider.additional_secrets || {}).some(Boolean)
      || JSON.stringify(draftProvider.models) !== JSON.stringify(savedProvider.models)
  })
))
const providerSelected = computed(() => providerDraft.active_provider || '')
const selectedProviderModels = computed(() => providerSelected.value ? providerDraft.providers[providerSelected.value].models : [])
const providerIds = computed(() => Object.keys(providerDraft.providers))
const activeProviderOptions = computed(() => [{ value: '', label: '暂不启用供应商' }, ...providerIds.value.map(id => ({ value: id, label: providerTitle(id) }))])
const activeModelOptions = computed(() => [{ value: '', label: '请选择模型' }, ...selectedProviderModels.value.map(model => ({ value: model.id, label: model.display_name + '（' + model.id + '）' }))])
const selectedProviderConfig = computed(() => providerDraft.providers[selectedProviderId.value || 'openai'])
const selectedCatalogEntry = computed(() => catalogById.value.get(selectedProviderConfig.value.preset_id))
const visibleProviderModels = computed(() => {
  const keyword = modelQuery.value.trim().toLocaleLowerCase()
  return selectedProviderConfig.value.models.filter(model => !keyword
    || model.id.toLocaleLowerCase().includes(keyword) || model.display_name.toLocaleLowerCase().includes(keyword))
})
watch(selectedProviderId, () => { modelQuery.value = '' })
const providerEndpointOptions = computed(() => [...new Set([selectedProviderConfig.value.base_url, ...(selectedCatalogEntry.value?.endpoint_candidates || [])])].filter(Boolean).map(value => ({ value, label: value })))
const selectedProtocol = computed(() => providerProtocol(selectedProviderId.value, selectedProviderConfig.value))
const selectedAuthType = computed(() => providerAuthType(selectedProviderId.value, selectedProviderConfig.value))
const templateParameters = computed(() => Object.entries(selectedCatalogEntry.value?.template_values || {}).filter(([key]) => ['ACCOUNT_ID', 'GATEWAY_ID', 'AZURE_RESOURCE_NAME'].includes(key)))
const providerFetchPending = computed(() => Object.values(providerFetchBusy).some(Boolean))
const providerCanSave = computed(() => savedProviderSettings.value !== null && providerDirty.value && !providerSaving.value && !providerLoading.value && !providerFetchPending.value
  && (!providerDraft.active_provider || providerDraft.providers[providerDraft.active_provider].models.some(model => model.id === providerDraft.active_model)))

async function loadProviders() {
  if (!props.loadProviderSettings || providerLoading.value) return
  const ticket = ++providerGeneration
  providerLoading.value = true
  providerLoadError.value = ''
  try {
    const [settings, catalog] = await Promise.all([props.loadProviderSettings(), loadProviderCatalog()])
    if (providerCurrent(ticket)) { catalogEntries.value = catalog.entries; applyProviderSettings(settings) }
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
  for (const id of Object.keys(providerFetchError)) {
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
    const config = providerSettingsPayload({ active_provider: '', active_model: '', providers: providerDraft.providers }).providers[id]
    delete config.models
    const result = await props.fetchProviderModels({ provider: id, ...config, include_reference: true })
    if (!active || !providerDraft.providers[id]) return
    providerDraft.providers[id].models = normalizeProviderModels(result.models)
    providerFetchStatus[id] = providerDraft.providers[id].models.length
      ? `获取到 ${providerDraft.providers[id].models.length} 个模型。`
      : '供应商未返回可用模型。'
    providerMetadataNote[id] = result.metadata_note || '供应商未提供完整能力信息，未知项保持为空。'
    if (providerDraft.active_provider === id && !providerDraft.providers[id].models.some(model => model.id === providerDraft.active_model)) providerDraft.active_model = providerDraft.providers[id].models[0]?.id || ''
  } catch (error) {
    if (active && error?.name !== 'AbortError') providerFetchError[id] = error?.message || '获取模型失败，请检查地址和密钥后重试。'
  } finally {
    if (active) providerFetchBusy[id] = false
  }
}

function referenceCapabilities(reference) {
  return [
    reference.context_window !== null ? `上下文 ${reference.context_window.toLocaleString('zh-CN')} token` : '',
    reference.max_input_tokens !== null ? `最大输入 ${reference.max_input_tokens.toLocaleString('zh-CN')} token` : '',
    reference.thinking === null ? '' : reference.thinking ? '可思考' : '不可思考',
    reference.vision === null ? '' : reference.vision ? '可识图' : '不可识图',
    reference.max_output_tokens == null ? '' : `最大输出 ${reference.max_output_tokens.toLocaleString('zh-CN')} token`,
    reference.tool_call == null ? '' : reference.tool_call ? '可调用工具' : '不可调用工具',
    reference.audio_input == null ? '' : reference.audio_input ? '支持音频输入' : '不支持音频输入',
  ].filter(Boolean).join(' · ')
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
  if (Object.hasOwn(providerDraft.providers, id)) { selectedProviderId.value = id; providerSection.value = 'editor'; manualModelId.value = ''; deleteProviderId.value = '' }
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
  return providerDraft.providers[id]?.name || PROVIDER_INFO[id]?.title || '自定义供应商'
}

function protocolTitle(protocol) { return PROVIDER_PROTOCOLS.find(option => option.value === protocol)?.label || protocol }
function addProvider(preset = null) {
  if (providerSaving.value || providerFetchPending.value || providerIds.value.length >= 128) return
  const id = `p-${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`
  providerDraft.providers[id] = {
    preset_id: preset?.id || '', name: preset?.name || '自定义供应商',
    base_url: preset?.base_url || '', protocol: preset?.protocol || 'openai', auth_type: preset?.auth_type || 'bearer',
    models_url: preset?.models_url || '', website_url: preset?.website_url || '', notes: '',
    region: preset?.protocol === 'bedrock' ? preset?.template_values?.region?.defaultValue || preset?.template_values?.AWS_REGION?.defaultValue || preset?.base_url?.match(/bedrock-runtime\.([a-z0-9-]+)\.amazonaws\.com/)?.[1] || 'us-east-1' : '',
    api_version: preset?.query_params?.['api-version'] || (preset?.protocol === 'azure' ? '2024-10-21' : ''),
    protocol_detail: preset?.protocol_detail || preset?.protocol || 'openai', endpoint_is_full_url: preset?.endpoint_is_full_url || false,
    template_values: Object.fromEntries(Object.entries(preset?.template_values || {}).filter(([key]) => ['ACCOUNT_ID', 'GATEWAY_ID', 'AZURE_RESOURCE_NAME'].includes(key)).map(([key, field]) => [key, field.defaultValue || ''])),
    api_key: '', api_key_configured: false, clear_api_key: false, models: [],
    secrets: Object.fromEntries(PROVIDER_SECRET_FIELDS.map(key => [key, key === 'custom_headers' && Object.keys(preset?.headers || {}).length ? JSON.stringify(preset.headers, null, 2) : ''])),
    additional_secrets: {}, clear_secrets: [],
  }
  selectedProviderId.value = id; providerSection.value = 'editor'; manualModelId.value = ''; deleteProviderId.value = ''
}
function removeProvider(id) {
  if (PROVIDER_IDS.includes(id) || providerSaving.value || providerFetchPending.value) return
  if (deleteProviderId.value !== id) { deleteProviderId.value = id; return }
  delete providerDraft.providers[id]
  if (providerDraft.active_provider === id) selectProvider('')
  selectedProviderId.value = providerIds.value[0] || 'openai'
  deleteProviderId.value = ''
}
function addManualModel() {
  const id = manualModelId.value.trim()
  if (!id || id.length > 256 || Array.from(id).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return
  const config = selectedProviderConfig.value
  if (!config.models.some(model => model.id === id)) config.models.push(...normalizeProviderModels([{ id }]))
  manualModelId.value = ''
}
function removeModel(id) {
  const config = selectedProviderConfig.value
  config.models = config.models.filter(model => model.id !== id)
  if (providerDraft.active_provider === selectedProviderId.value && providerDraft.active_model === id) {
    if (config.models.length) providerDraft.active_model = config.models[0].id
    else selectProvider('')
  }
}
function toggleClearSecret(key, checked) {
  const config = selectedProviderConfig.value
  config.clear_secrets = checked ? [...new Set([...config.clear_secrets, key])] : config.clear_secrets.filter(item => item !== key)
}
function useProtocol(protocol) {
  selectedProviderConfig.value.protocol = protocol
  selectedProviderConfig.value.auth_type = ({ anthropic: 'x-api-key', gemini: 'google-api-key', ollama: 'none', azure: 'api-key', bedrock: 'aws-sigv4', account: 'oauth' })[protocol] || 'bearer'
}
function useEndpoint(baseUrl) {
  const config = selectedProviderConfig.value
  const previousBase = config.base_url
  if (config.models_url && previousBase && config.models_url.startsWith(previousBase + '/')) config.models_url = baseUrl + config.models_url.slice(previousBase.length)
  else if (config.models_url && baseUrl !== previousBase) config.models_url = ''
  config.base_url = baseUrl
}
function applyAddressTemplate() {
  const config = selectedProviderConfig.value
  const params = { ...config.template_values, AWS_REGION: config.region, region: config.region }
  const replace = text => Object.entries(params).reduce((value, [key, replacement]) => {
    if (!replacement || !/^[a-zA-Z0-9._-]+$/.test(replacement)) return value
    return value.replaceAll('${' + key + '}', replacement).replaceAll('{' + key + '}', replacement)
      .replaceAll(key === 'AZURE_RESOURCE_NAME' ? 'YOUR_RESOURCE_NAME' : 'YOUR_' + key, replacement)
  }, text)
  config.base_url = replace(selectedCatalogEntry.value?.base_url || config.base_url || (config.protocol === 'bedrock' ? 'https://bedrock-runtime.${AWS_REGION}.amazonaws.com' : ''))
  if (config.protocol === 'bedrock' && /^[a-z]{2}(?:-[a-z]+)+-[0-9]+$/.test(config.region)) config.base_url = config.base_url.replace(/(bedrock-runtime.)[a-z0-9-]+(.amazonaws.com)/, '$1' + config.region + '$2')
  config.models_url = replace(selectedCatalogEntry.value?.models_url || config.models_url || '')
}

async function save() {
  if (!canSave.value) return
  const ticket = ++generation
  saving.value = true
  saveError.value = ''
  saveStatus.value = ''
  try {
    const settings = await props.saveSettings({ ...parsed.value.settings, auto_reply_enabled: autoReplyEnabled.value })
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

watch(() => JSON.stringify([...BOT_SETTINGS_FIELDS.map(key => draft[key]), autoReplyEnabled.value]), () => {
  saveError.value = ''
  saveStatus.value = ''
}, { flush: 'sync' })
watch(() => JSON.stringify(providerDraft), () => {
  providerSaveError.value = ''
  providerSaveStatus.value = ''
}, { flush: 'sync' })
watch(() => props.initialTab, tab => { if (BOT_SETTINGS_TABS.includes(tab)) activeTab.value = tab })
watch([activeTab, basicSection, providerSection, selectedProviderId, connectionSection], async () => {
  await nextTick()
  if (active && contentPanel.value?.getBoundingClientRect?.().top < 0) contentPanel.value.scrollIntoView({ block: 'start' })
})
watch(catalogCategory, () => { catalogPresetId.value = '' })
watch(activeTab, (tab, previous) => {
  if (tab === 'providers' && !savedProviderSettings.value && !providerLoading.value) loadProviders()
  if (previous !== undefined) emit('tab-change', tab)
}, { immediate: true })
onMounted(load)
onBeforeUnmount(() => { active = false; generation += 1 })
</script>

<template>
  <div class="bot-settings" aria-label="机器人设置">
    <nav class="bot-settings-tabs" role="tablist" aria-label="设置分类" aria-orientation="horizontal">
      <button id="bot-settings-basic-tab" type="button" role="tab" aria-controls="bot-settings-basic-panel" class="bot-settings-tab" :class="{ 'is-active': activeTab === 'basic' }" :aria-selected="activeTab === 'basic'" :tabindex="activeTab === 'basic' ? 0 : -1" @click="activeTab = 'basic'" @keydown="onTabKeydown($event, 'basic')">基础设置</button>
      <button id="bot-settings-providers-tab" type="button" role="tab" aria-controls="bot-settings-providers-panel" class="bot-settings-tab" :class="{ 'is-active': activeTab === 'providers' }" :aria-selected="activeTab === 'providers'" :tabindex="activeTab === 'providers' ? 0 : -1" @click="activeTab = 'providers'" @keydown="onTabKeydown($event, 'providers')">供应商</button>
      <button id="bot-settings-connection-tab" type="button" role="tab" aria-controls="bot-settings-connection-panel" class="bot-settings-tab" :class="{ 'is-active': activeTab === 'connection' }" :aria-selected="activeTab === 'connection'" :tabindex="activeTab === 'connection' ? 0 : -1" @click="activeTab = 'connection'" @keydown="onTabKeydown($event, 'connection')">接入配置</button>
    </nav>

    <div class="bot-settings-studio">
      <div class="bot-settings-sidebar">
        <div class="bot-settings-section-navigation">
          <span class="bot-settings-nav-label">{{ activeTab === 'basic' ? '回复与权限' : activeTab === 'providers' ? '模型与服务' : '连接与配置' }}</span>
          <nav v-if="activeTab === 'basic'" class="bot-settings-section-nav" aria-label="基础设置内容">
            <button v-for="section in basicSections" :id="'settings-basic-' + section.id" :key="section.id" type="button" class="bot-settings-section-button" :class="{ 'is-selected': basicSection === section.id }" :aria-pressed="basicSection === section.id" :aria-controls="'settings-content-' + section.id" @click="basicSection = section.id">
              <span>{{ section.title }}</span>
              <span v-if="parsed.errors[section.id]" class="bot-settings-nav-indicator is-invalid" aria-label="有输入错误">!</span>
              <span v-else-if="savedSettings && (section.id === 'auto-reply' ? autoReplyEnabled !== savedSettings.auto_reply_enabled : draft[section.id] !== savedSettings[section.id].join('\n'))" class="bot-settings-nav-indicator" aria-label="有未保存修改">·</span>
            </button>
          </nav>
          <template v-else-if="activeTab === 'providers'">
            <nav class="bot-settings-section-nav" aria-label="供应商设置内容">
              <button v-for="section in providerSections" :id="'settings-provider-' + section.id" :key="section.id" type="button" class="bot-settings-section-button" :class="{ 'is-selected': providerSection === section.id }" :aria-pressed="providerSection === section.id" :aria-controls="'settings-provider-content-' + section.id" @click="providerSection = section.id">{{ section.title }}</button>
            </nav>
            <nav v-if="savedProviderSettings" class="bot-settings-provider-selector" aria-label="选择供应商来源">
              <span class="bot-settings-nav-label">我的配置 <span>{{ providerIds.length }}</span></span>
              <button v-for="id in providerIds" :id="'bot-settings-provider-choice-' + id" :key="id" type="button" class="bot-settings-provider-choice" :class="{ 'is-selected': providerSection === 'editor' && selectedProviderId === id }" :aria-pressed="providerSection === 'editor' && selectedProviderId === id" aria-controls="settings-provider-content-editor" :disabled="providerSaving || providerFetchPending" @click="selectProviderForEditing(id)">
                <span class="bot-settings-provider-choice-heading">
                  <strong>{{ providerTitle(id) }}</strong>
                  <span v-if="providerDraft.active_provider === id" class="bot-settings-current-badge">使用中</span>
                </span>
                <span class="bot-settings-provider-choice-meta">
                  <span>{{ providerProtocol(id, providerDraft.providers[id]) }}</span>
                  <span>{{ providerDraft.providers[id].models.length }} 个模型</span>
                </span>
              </button>
            </nav>
          </template>
          <nav v-else class="bot-settings-section-nav" aria-label="接入配置内容">
            <button v-for="section in connectionSections" :id="'settings-connection-' + section.id" :key="section.id" type="button" class="bot-settings-section-button" :class="{ 'is-selected': connectionSection === section.id }" :aria-pressed="connectionSection === section.id" :aria-controls="'connection-content-' + section.id" @click="connectionSection = section.id">{{ section.title }}</button>
          </nav>
        </div>
      </div>

      <section v-if="activeTab === 'basic'" id="bot-settings-basic-panel" ref="contentPanel" class="bot-settings-tab-panel" role="tabpanel" aria-labelledby="bot-settings-basic-tab" tabindex="0">
        <header class="bot-settings-panel-heading">
          <h2>{{ currentSection.title }}</h2>
          <p>{{ currentSection.description }}</p>
        </header>

        <div v-if="loading" class="bot-settings-state" role="status" aria-live="polite">正在加载机器人设置…</div>
        <div v-else-if="loadError" class="bot-settings-state bot-settings-load-error" role="alert">
          <p>{{ loadError }}</p>
          <button id="bot-settings-retry" type="button" class="bot-settings-secondary" @click="load">重新加载</button>
        </div>

        <form v-else-if="savedSettings" class="bot-settings-form" :aria-busy="saving" @submit.prevent="save">
          <div id="settings-content-auto-reply" class="bot-settings-content" :hidden="basicSection !== 'auto-reply'">
            <label class="bot-settings-auto-reply">
              <input id="bot-settings-auto_reply_enabled" v-model="autoReplyEnabled" type="checkbox" role="switch" :aria-checked="autoReplyEnabled" :disabled="busy" />
              <span>
                <strong>启用私聊自动回复</strong>
                <small>先在“供应商”中选择可用模型。私聊无需唤醒词，每条回复最多 2000 个字符。</small>
              </span>
            </label>
            <p class="bot-settings-hint">启用后，文字、引用、图片、语音、视频、文件等真实私聊通过用户白名单校验即可调用已选模型。附带文字会保留，媒体以类型说明交给模型，暂不识别媒体内容。群聊唤醒词独立配置，当前不启用群聊自动回复。</p>
            <button type="button" class="bot-settings-secondary" @click="activeTab = 'providers'; providerSection = 'current'">配置供应商与模型 <span aria-hidden="true">↗</span></button>
          </div>
          <div class="bot-settings-fields">
            <section v-for="field in fields" :id="'settings-content-' + field.key" :key="field.key" class="bot-settings-card bot-settings-content" :hidden="basicSection !== field.key" :class="{ 'bot-settings-commands': field.key === 'trigger_commands' }">
              <div class="bot-settings-card-heading">
                <label :for="`bot-settings-${field.key}`">{{ field.key === 'trigger_commands' ? '唤醒词列表' : field.key === 'user_whitelist' ? '允许的 QQ 号' : '允许的群号' }}</label>
                <span class="bot-settings-count" :class="{ 'is-invalid': parsed.errors[field.key] }">{{ parsed.settings[field.key].length }} / {{ field.limit }} {{ field.label }}</span>
              </div>
              <p :id="`bot-settings-${field.key}-hint`" class="bot-settings-hint">{{ field.hint }}</p>
              <textarea
                :id="`bot-settings-${field.key}`"
                :name="field.key"
                :value="draft[field.key]"
                :placeholder="field.placeholder"
                :rows="8"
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

          <div class="bot-settings-whitelist-note" :hidden="!['user_whitelist', 'group_whitelist'].includes(basicSection)" :class="{ 'is-enabled': whitelistEnabled }">
            <strong>{{ whitelistTitle }}</strong>
            <p>两个白名单都为空时，不限制会话。任意一个填写后，私聊只允许用户白名单，群聊只允许群白名单；留空的那一类会话不回复。</p>
            <span>计数按去除空行、首尾空白和重复项后的非空条目计算，保存时会统一整理。</span>
          </div>

          <p v-if="saveError" class="bot-settings-save-error" role="alert">{{ saveError }}</p>
          <div class="bot-settings-actions" :class="{ 'has-pending-changes': dirty || saving }">
            <p id="bot-settings-status" class="bot-settings-status" :class="{ 'is-dirty': dirty, 'is-success': saveStatus }" role="status" aria-live="polite">{{ stateText }}</p>
            <div>
              <button id="bot-settings-reset" type="button" class="bot-settings-secondary" :disabled="!dirty || busy" @click="resetChanges">撤销修改</button>
              <button id="bot-settings-save" type="submit" class="bot-settings-primary" :disabled="!canSave">{{ saving ? '正在保存…' : '保存设置' }}</button>
            </div>
          </div>
        </form>

        <details class="bot-settings-integration-note" :hidden="basicSection !== 'auto-reply'">
          <summary>回复逻辑接入说明</summary>
          <p>自动回复处理当前账号的真实私聊消息，包括文字、引用、图片和其他媒体，无需唤醒词。引用和媒体段会转换为类型说明，保留消息附带的文字；暂不读取被引用的原文，也不执行识图、语音转写或文件解析。服务端重新检查用户白名单和消息所属账号后，才会调用当前模型并发送纯文本回复。群聊唤醒词仅约束群聊；群聊、模拟事件和消息回显不会触发自动回复。</p>
        </details>
      </section>

      <section v-else-if="activeTab === 'providers'" id="bot-settings-providers-panel" ref="contentPanel" class="bot-settings-tab-panel" role="tabpanel" aria-labelledby="bot-settings-providers-tab" tabindex="0">
        <header class="bot-settings-panel-heading">
          <h2>{{ currentSection.title }}</h2>
          <p>{{ currentSection.description }}</p>
        </header>

        <div v-if="providerLoading" class="bot-settings-state" role="status" aria-live="polite">正在加载供应商设置…</div>
        <div v-else-if="providerLoadError" class="bot-settings-state bot-settings-load-error" role="alert">
          <p>{{ providerLoadError }}</p>
          <button id="bot-settings-provider-retry" type="button" class="bot-settings-secondary" @click="loadProviders">重新加载</button>
        </div>

        <form v-else-if="savedProviderSettings" class="bot-settings-provider-form" :aria-busy="providerSaving || providerFetchPending" @submit.prevent="saveProviders">
          <section id="settings-provider-content-current" class="bot-settings-card bot-settings-active-provider bot-settings-content" :hidden="providerSection !== 'current'">
            <div class="bot-settings-active-grid">
              <label for="bot-settings-active-provider">当前供应商
                <AppSelect id="bot-settings-active-provider" v-model="providerDraft.active_provider" :options="activeProviderOptions" aria-label="当前供应商" filterable :disabled="providerSaving || providerFetchPending" @change="selectProvider(providerDraft.active_provider)" />
              </label>
              <label for="bot-settings-active-model">当前模型
                <AppSelect id="bot-settings-active-model" v-model="providerDraft.active_model" :options="activeModelOptions" aria-label="当前模型" filterable :disabled="providerSaving || providerFetchPending || !providerSelected" />
              </label>
            </div>
            <p class="bot-settings-hint">只有同时选择供应商和模型后才能保存启用状态；供应商配置本身可以先获取模型再保存。</p>
          </section>

          <section id="settings-provider-content-catalog" class="bot-settings-card provider-catalog bot-settings-content" :hidden="providerSection !== 'catalog'" aria-label="添加供应商配置">
            <span class="bot-settings-count">{{ catalogEntries.length }} 个来源与协议预设</span>
            <p class="bot-settings-hint">目录对照 Cherry-blossoms-api 的全部供应商预设，保留地区、套餐和接口差异。选择模板不会访问供应商；添加后再填写凭据并保存。</p>
            <div class="provider-catalog-controls">
              <label for="provider-catalog-category">分类<AppSelect id="provider-catalog-category" v-model="catalogCategory" :options="catalogCategoryOptions" aria-label="供应商目录分类" :disabled="providerSaving || providerFetchPending" /></label>
              <label for="provider-catalog-select">搜索供应商<AppSelect id="provider-catalog-select" v-model="catalogPresetId" :options="catalogOptions" aria-label="搜索供应商预设" placeholder="输入供应商名称或协议" filterable :disabled="providerSaving || providerFetchPending" /></label>
            </div>
            <p v-if="catalogEntry" class="provider-catalog-preview">{{ catalogEntry.name }} · {{ protocolTitle(catalogEntry.protocol) }}<br />{{ catalogEntry.base_url || '添加后填写服务地址，或查看账号模板说明。' }}<br />来源：{{ [...new Set(catalogEntry.sources.map(source => source.file.replace('src/config/', '').replace('ProviderPresets.ts', '')))].join('、') }}<template v-for="limitation in catalogEntry.limitations" :key="limitation"><br />{{ limitation }}</template></p>
            <div class="provider-catalog-actions">
              <button id="provider-add-preset" type="button" class="bot-settings-primary" :disabled="!catalogEntry || providerSaving || providerFetchPending || providerIds.length >= 128" @click="addProvider(catalogEntry)">添加所选供应商</button>
              <button id="provider-custom-add" type="button" class="bot-settings-secondary" :disabled="providerSaving || providerFetchPending || providerIds.length >= 128" @click="addProvider()">添加自定义配置</button>
            </div>
          </section>

          <section id="settings-provider-content-editor" class="bot-settings-card bot-settings-provider-card bot-settings-content" :hidden="providerSection !== 'editor'" :aria-label="providerTitle(selectedProviderId || 'openai') + ' 配置'">
            <div class="bot-settings-provider-heading">
              <p>{{ selectedProviderId === 'compatible' ? CUSTOM_PROVIDER_SOURCE_INFO[selectedProviderConfig.source]?.description : PROVIDER_INFO[selectedProviderId || 'openai']?.description || protocolTitle(selectedProtocol) }}</p>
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
            <template v-else-if="!PROVIDER_IDS.includes(selectedProviderId)">
              <label :for="`bot-settings-provider-${selectedProviderId}-name`">配置名称</label>
              <input :id="`bot-settings-provider-${selectedProviderId}-name`" v-model="selectedProviderConfig.name" maxlength="80" :disabled="providerSaving || providerFetchPending" />
            </template>
            <div v-if="!PROVIDER_IDS.includes(selectedProviderId) || selectedProviderId === 'compatible'" class="provider-fields-grid">
              <label for="provider-protocol">接口协议<AppSelect id="provider-protocol" :model-value="selectedProtocol" :options="PROVIDER_PROTOCOLS" aria-label="供应商接口协议" :disabled="providerSaving || providerFetchPending" @update:model-value="useProtocol" /></label>
              <label for="provider-auth">认证方式<AppSelect id="provider-auth" :model-value="selectedAuthType" :options="PROVIDER_AUTH_TYPES" aria-label="供应商认证方式" :disabled="providerSaving || providerFetchPending" @update:model-value="selectedProviderConfig.auth_type = $event" /></label>
            </div>
            <p v-if="selectedProtocol === 'account'" class="provider-callout">此项是参考项目的客户端登录或插件模板。本控制台不托管第三方账号登录；如需接入，请添加该服务的 API 配置或自建网关。可以保存备注和手动模型，不会尝试自动登录。</p>

            <label :for="`bot-settings-provider-${selectedProviderId || 'openai'}-url`">API 地址</label>
            <input :id="`bot-settings-provider-${selectedProviderId || 'openai'}-url`" v-model="selectedProviderConfig.base_url" :readonly="selectedProviderId === 'openai' || selectedProviderId === 'claude'" :placeholder="PROVIDER_INFO[selectedProviderId || 'openai']?.baseUrl || '例如 https://api.example.com/v1'" :disabled="providerSaving || providerFetchPending" autocomplete="url" spellcheck="false" />
            <p class="bot-settings-hint">{{ selectedProviderId === 'openai' || selectedProviderId === 'claude' ? '官方 API 地址固定；自定义地址请另加配置。' : '使用供应商提供的完整 API 基础地址，保留版本和套餐路径；地址模板中的占位符需替换。HTTPS 为首选，本地服务可使用 HTTP。' }}</p>

            <template v-if="!['none', 'oauth', 'aws-sigv4'].includes(selectedAuthType)">
              <label :for="`bot-settings-provider-${selectedProviderId || 'openai'}-key`">API Key</label>
              <input :id="`bot-settings-provider-${selectedProviderId || 'openai'}-key`" v-model="selectedProviderConfig.api_key" type="password" placeholder="留空表示保持已保存的密钥" :disabled="providerSaving || providerFetchPending" autocomplete="off" spellcheck="false" @input="selectedProviderConfig.clear_api_key = false" />
              <label class="bot-settings-clear-key"><input v-model="selectedProviderConfig.clear_api_key" type="checkbox" :disabled="providerSaving || providerFetchPending || !selectedProviderConfig.api_key_configured" />清除已保存密钥</label>
            </template>

            <template v-if="selectedProtocol === 'bedrock'">
              <label for="provider-region">AWS 区域</label>
              <input id="provider-region" v-model="selectedProviderConfig.region" :disabled="providerSaving || providerFetchPending" placeholder="us-east-1" />
              <template v-for="field in selectedAuthType === 'aws-sigv4' ? ['aws_access_key_id', 'aws_secret_access_key', 'aws_session_token'] : []" :key="field">
                <label :for="`provider-${field}`">{{ { aws_access_key_id: 'AWS Access Key ID', aws_secret_access_key: 'AWS Secret Access Key', aws_session_token: 'AWS Session Token（可选）' }[field] }}</label>
                <input :id="`provider-${field}`" v-model="selectedProviderConfig.secrets[field]" type="password" autocomplete="off" :placeholder="selectedProviderConfig.secrets_configured?.[field] ? '已保存；留空保留' : '未配置'" :disabled="providerSaving || providerFetchPending" />
                <label v-if="selectedProviderConfig.secrets_configured?.[field]" class="bot-settings-clear-key"><input type="checkbox" :checked="selectedProviderConfig.clear_secrets.includes(field)" :disabled="providerSaving || providerFetchPending" @change="toggleClearSecret(field, $event.target.checked)" />清除此凭据</label>
              </template>
            </template>

            <template v-if="selectedProtocol === 'azure'">
              <label for="provider-api-version">API Version</label>
              <input id="provider-api-version" v-model="selectedProviderConfig.api_version" :disabled="providerSaving || providerFetchPending" placeholder="2024-10-21" />
            </template>

            <div v-if="templateParameters.length" class="provider-advanced">
              <strong>地址模板参数</strong>
              <label v-for="[key, field] in templateParameters" :key="key" :for="`provider-template-${key}`">{{ field.label || key }}<input :id="`provider-template-${key}`" v-model="selectedProviderConfig.template_values[key]" :placeholder="field.placeholder || key" :disabled="providerSaving || providerFetchPending" /></label>
              <button id="provider-apply-template" type="button" class="bot-settings-secondary" :disabled="providerSaving || providerFetchPending" @click="applyAddressTemplate">应用到 API 地址</button>
            </div>
            <button v-if="selectedProtocol === 'bedrock'" id="provider-apply-region" type="button" class="bot-settings-secondary" :disabled="providerSaving || providerFetchPending" @click="applyAddressTemplate">按 AWS 区域填入地址</button>

            <details class="provider-advanced">
              <summary>高级配置与来源</summary>
              <label v-if="selectedCatalogEntry?.endpoint_candidates.length" for="provider-endpoint-candidate">参考备用地址<AppSelect id="provider-endpoint-candidate" :model-value="selectedProviderConfig.base_url" :options="providerEndpointOptions" aria-label="供应商参考备用地址" filterable :disabled="providerSaving || providerFetchPending" @update:model-value="useEndpoint" /></label>
              <label for="provider-models-url">模型列表地址（可选）</label>
              <input id="provider-models-url" v-model="selectedProviderConfig.models_url" :disabled="providerSaving || providerFetchPending" placeholder="留空按协议生成；必须与 API 地址同源" autocomplete="url" />
              <label class="bot-settings-clear-key"><input v-model="selectedProviderConfig.endpoint_is_full_url" type="checkbox" :disabled="providerSaving || providerFetchPending" />API 地址是完整推理 URL（需单独填写模型列表地址）</label>
              <label for="provider-website">官网（可选）</label>
              <input id="provider-website" v-model="selectedProviderConfig.website_url" :disabled="providerSaving || providerFetchPending" autocomplete="url" />
              <label for="provider-notes">备注</label>
              <textarea id="provider-notes" v-model="selectedProviderConfig.notes" maxlength="4000" rows="2" :disabled="providerSaving || providerFetchPending" />
              <label for="provider-custom-headers">额外请求头（JSON，仅写入）</label>
              <textarea id="provider-custom-headers" v-model="selectedProviderConfig.secrets.custom_headers" rows="3" :disabled="providerSaving || providerFetchPending" spellcheck="false" autocomplete="off" :placeholder="selectedProviderConfig.secrets_configured?.custom_headers ? '请求头已保存；留空保留' : '例如 { &quot;User-Agent&quot;: &quot;my-client&quot; }'" />
              <label v-if="selectedProviderConfig.secrets_configured?.custom_headers" class="bot-settings-clear-key"><input type="checkbox" :checked="selectedProviderConfig.clear_secrets.includes('custom_headers')" :disabled="providerSaving || providerFetchPending" @change="toggleClearSecret('custom_headers', $event.target.checked)" />清除额外请求头</label>
              <p v-if="selectedCatalogEntry" class="bot-settings-hint">模板：{{ selectedCatalogEntry.name }} · {{ selectedCatalogEntry.protocol_detail }}<br />{{ selectedCatalogEntry.sources.map(source => source.file).join('、') }}</p>
              <p v-for="limitation in selectedCatalogEntry?.limitations || []" :key="limitation" class="bot-settings-hint">{{ limitation }}</p>
            </details>

            <div class="bot-settings-model-heading">
              <strong>模型列表</strong>
              <button :id="`bot-settings-provider-${selectedProviderId || 'openai'}-fetch`" type="button" class="bot-settings-secondary" :disabled="providerSaving || providerFetchPending || selectedProtocol === 'account'" @click="fetchModels(selectedProviderId || 'openai')">{{ providerFetchBusy[selectedProviderId || 'openai'] ? '获取中…' : '获取模型与能力' }}</button>
            </div>
            <p class="bot-settings-provider-note">供应商确认值优先，未声明的能力保持未知。获取时会查询 models.dev 公共目录，参考信息单独展示，不代表当前接口支持；不会向该目录发送接口地址或凭据。</p>
            <p v-if="providerFetchError[selectedProviderId || 'openai']" class="bot-settings-field-error" role="alert">{{ providerFetchError[selectedProviderId || 'openai'] }}</p>
            <p v-if="providerFetchStatus[selectedProviderId || 'openai']" class="bot-settings-provider-note" role="status" aria-live="polite">{{ providerFetchStatus[selectedProviderId || 'openai'] }}</p>
            <p v-if="providerMetadataNote[selectedProviderId || 'openai']" class="bot-settings-provider-note">{{ providerMetadataNote[selectedProviderId || 'openai'] }}</p>

            <div v-if="selectedProviderConfig.models.length" class="provider-model-tools">
              <input id="provider-model-search" v-model="modelQuery" type="search" aria-label="筛选已添加的模型" placeholder="按名称或模型 ID 查找" autocomplete="off" @keydown.enter.prevent @keydown.esc="modelQuery = ''" />
              <span role="status">{{ visibleProviderModels.length }} / {{ selectedProviderConfig.models.length }} 个模型</span>
            </div>

            <div v-if="selectedProviderConfig.models.length" class="bot-settings-model-list">
              <label v-for="model in visibleProviderModels" :key="model.id" class="bot-settings-model-row" :class="{ 'is-selected': providerDraft.active_provider === selectedProviderId && providerDraft.active_model === model.id }">
                <input type="radio" :name="`active-model-${selectedProviderId}`" :checked="providerDraft.active_provider === selectedProviderId && providerDraft.active_model === model.id" :disabled="providerSaving || providerFetchPending" @change="selectProvider(selectedProviderId); providerDraft.active_model = model.id" />
                <span class="bot-settings-model-main"><strong>{{ model.display_name }}</strong><code>{{ model.id }}</code></span>
                <span class="bot-settings-model-capabilities">
                  <span>{{ model.context_window ? `${(model.context_window / 1000000).toFixed(model.context_window >= 1000000 ? 1 : 2)}M 上下文` : '上下文未知' }}</span>
                  <span v-if="model.max_input_tokens">{{ (model.max_input_tokens / 1000000).toFixed(model.max_input_tokens >= 1000000 ? 1 : 2) }}M 最大输入</span>
                  <span>{{ model.thinking === null ? '思考未知' : model.thinking ? '可思考' : '不可思考' }}</span>
                  <span>{{ model.vision === null ? '识图未知' : model.vision ? '可识图' : '不可识图' }}</span>
                  <span>{{ model.max_output_tokens == null ? '最大输出未知' : `${model.max_output_tokens.toLocaleString('zh-CN')} token 最大输出` }}</span>
                  <span>{{ model.tool_call == null ? '工具调用未知' : model.tool_call ? '可调用工具' : '不可调用工具' }}</span>
                  <span>{{ model.audio_input == null ? '音频输入未知' : model.audio_input ? '支持音频输入' : '不支持音频输入' }}</span>
                </span>
                <span v-if="model.reference" class="provider-model-reference">
                  <strong>models.dev 参考（非当前接口确认）</strong>
                  <span>{{ referenceCapabilities(model.reference) }}</span>
                  <span>来源 {{ model.reference.provider_id }} · {{ model.reference.match === 'endpoint' ? '同接口、完整 ID 匹配' : '仅完整 ID 匹配' }}</span>
                </span>
                <button type="button" class="provider-model-remove" :aria-label="`移除模型 ${model.id}`" :disabled="providerSaving || providerFetchPending" @click.prevent.stop="removeModel(model.id)">移除</button>
              </label>
              <p v-if="!visibleProviderModels.length" class="bot-settings-empty-models">没有匹配的模型，请尝试其他名称或 ID。</p>
            </div>
            <p v-else class="bot-settings-empty-models">尚未获取模型。获取后会展示供应商返回的上下文和能力信息，未知项不会猜测。</p>
            <p v-if="selectedProviderConfig.models.length" class="bot-settings-provider-note">能力标签描述模型声明或目录参考。当前自动回复仍只发送文字和媒体类型说明，未启用音频解析或工具执行。</p>

            <div class="provider-manual-model">
              <label for="provider-manual-model-id">手动添加模型 ID
                <input id="provider-manual-model-id" v-model="manualModelId" maxlength="256" :disabled="providerSaving || providerFetchPending" placeholder="供应商未提供列表时，可填写实际模型 ID" @keydown.enter.prevent="addManualModel" />
              </label>
              <button id="provider-manual-model-add" type="button" class="bot-settings-secondary" :disabled="!manualModelId.trim() || providerSaving || providerFetchPending" @click="addManualModel">添加模型</button>
            </div>

            <details v-if="selectedCatalogEntry?.model_ids.length" class="provider-advanced">
              <summary>参考模板中的模型 ID（{{ selectedCatalogEntry.model_ids.length }}）</summary>
              <p class="bot-settings-hint">这些 ID 来自本机参考项目，不代表已向供应商核实可用性。添加后能力保持未知。</p>
              <div class="provider-reference-models">
                <button v-for="id in selectedCatalogEntry.model_ids" :key="id" type="button" class="bot-settings-secondary" :disabled="providerSaving || providerFetchPending || selectedProviderConfig.models.some(model => model.id === id)" @click="manualModelId = id; addManualModel()">{{ id }}</button>
              </div>
            </details>

            <div v-if="!PROVIDER_IDS.includes(selectedProviderId)" class="provider-remove">
              <button id="provider-remove" type="button" class="bot-settings-secondary" :disabled="providerSaving || providerFetchPending" @click="removeProvider(selectedProviderId)">{{ deleteProviderId === selectedProviderId ? '确认移除此配置（保存后生效）' : '移除此配置' }}</button>
              <button v-if="deleteProviderId === selectedProviderId" type="button" class="bot-settings-secondary" @click="deleteProviderId = ''">取消</button>
            </div>
          </section>

          <p v-if="providerSaveError" class="bot-settings-save-error" role="alert">{{ providerSaveError }}</p>
          <div class="bot-settings-actions" :class="{ 'has-pending-changes': providerDirty || providerSaving }">
            <p id="bot-settings-provider-status" class="bot-settings-status" :class="{ 'is-dirty': providerDirty, 'is-success': providerSaveStatus }" role="status" aria-live="polite">{{ providerSaving ? '正在保存供应商设置…' : providerSaveStatus || (providerDirty ? '有未保存修改。' : '已与服务器设置同步。') }}</p>
            <div>
              <button id="bot-settings-provider-reset" type="button" class="bot-settings-secondary" :disabled="!providerDirty || providerSaving || providerFetchPending" @click="resetProviders">撤销修改</button>
              <button id="bot-settings-provider-save" type="submit" class="bot-settings-primary" :disabled="!providerCanSave">{{ providerSaving ? '正在保存…' : '保存供应商设置' }}</button>
            </div>
          </div>
        </form>
      </section>

      <section v-else id="bot-settings-connection-panel" ref="contentPanel" class="bot-settings-tab-panel" role="tabpanel" aria-labelledby="bot-settings-connection-tab" tabindex="0">
        <header class="bot-settings-panel-heading">
          <div class="panel-heading-row">
            <h2>{{ currentSection.title }}</h2>
            <el-tag v-if="gatewayStatus" class="bot-settings-gateway-status" :type="gatewayStatus.online ? 'success' : gatewayStatus.offline ? 'danger' : 'info'" effect="light" round>{{ gatewayStatus.label }}</el-tag>
          </div>
          <p>{{ currentSection.description }}</p>
        </header>
        <ConnectionGuide v-model:section="connectionSection" :gateway-status="gatewayStatus" />
      </section>
    </div>
  </div>
</template>

<style scoped>
.bot-settings {
  display: grid;
  gap: 20px;
  min-width: 0;
}
.bot-settings [hidden] {
  display: none !important;
}

/* Segmented Capsule Tab Switcher */
.bot-settings-tabs {
  display: inline-flex;
  align-items: center;
  justify-self: start;
  gap: 4px;
  padding: 5px;
  border: 1px solid var(--color-border);
  border-radius: 14px;
  background: var(--color-surface);
  box-shadow: 0 4px 16px var(--color-shadow);
  max-width: 100%;
  overflow-x: auto;
}
.bot-settings-tab {
  position: relative;
  border: 0;
  border-radius: 10px;
  min-height: 36px;
  padding: 0 18px;
  background: var(--color-transparent);
  color: var(--color-text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--dur-fast) ease, color var(--dur-fast) ease, box-shadow var(--dur-fast) ease;
}
.bot-settings-tab:hover {
  color: var(--color-text);
  background: var(--color-surface-hover);
}
.bot-settings-tab.is-active {
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-weight: 650;
  box-shadow: 0 4px 12px var(--color-shadow-accent);
}

/* Studio Two-Pane Workspace */
.bot-settings-studio {
  display: grid;
  grid-template-columns: 224px minmax(0, 1fr);
  gap: 24px;
  align-items: start;
  min-width: 0;
}
.bot-settings-sidebar {
  position: sticky;
  top: 84px;
  display: grid;
  align-content: start;
  padding: 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: 0 6px 20px var(--color-shadow);
  min-width: 0;
  max-height: calc(100dvh - 110px);
  overflow-y: auto;
  scrollbar-width: thin;
}
.bot-settings-nav-label {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 10px 6px;
  color: var(--color-text-muted);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}
.bot-settings-section-navigation { display: grid; gap: 10px; min-width: 0; }
.bot-settings-section-nav { display: grid; gap: 4px; min-width: 0; }
.bot-settings-section-button {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  width: 100%;
  min-height: 38px;
  padding: 8px 12px;
  border: 0;
  border-radius: 10px;
  background: var(--color-transparent);
  color: var(--color-text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--dur-fast) ease, color var(--dur-fast) ease, transform var(--dur-fast) var(--ease-spring);
}
.bot-settings-section-button:hover {
  background: var(--color-surface-hover);
  color: var(--color-text);
}
.bot-settings-section-button.is-selected {
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-weight: 650;
}
.bot-settings-nav-indicator { color: var(--color-warning); font-size: 18px; line-height: 1; }
.bot-settings-nav-indicator.is-invalid { color: var(--color-danger); font-size: 13px; font-weight: 700; }

/* Right Atelier Canvas */
.bot-settings-tab-panel {
  display: grid;
  align-content: start;
  gap: 20px;
  min-width: 0;
  width: 100%;
  max-width: 920px;
  padding: 26px 28px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: 0 8px 28px var(--color-shadow);
  animation: stageRise 220ms var(--ease-spring) backwards;
}
.bot-settings-panel-heading {
  display: grid;
  gap: 6px;
  min-width: 0;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--color-border);
}
.panel-heading-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.bot-settings-panel-heading h2 {
  margin: 0;
  color: var(--color-text);
  font-size: 19px;
  font-weight: 750;
  letter-spacing: -0.02em;
  overflow-wrap: anywhere;
}
.bot-settings-panel-heading p {
  max-width: 68ch;
  margin: 0;
  color: var(--color-text-muted);
  font-size: 12px;
  line-height: 1.8;
}
.bot-settings-state {
  display: grid;
  justify-items: center;
  gap: 12px;
  padding: 36px 20px;
  border: 1px dashed var(--color-border-strong);
  border-radius: 13px;
  background: var(--color-surface-muted);
  color: var(--color-text-secondary);
  font-size: 13px;
  text-align: center;
}
.bot-settings-state p { margin: 0; line-height: 1.8; overflow-wrap: anywhere; }
.bot-settings-load-error { color: var(--color-danger); }

/* Form & Tactile Switch */
.bot-settings-form { min-width: 0; }
.bot-settings-auto-reply {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  margin-bottom: 16px;
  padding: 18px 20px;
  border: 1px solid var(--color-border);
  border-radius: 14px;
  background: var(--color-surface-muted);
  color: var(--color-text);
  cursor: pointer;
  transition: border-color var(--dur-fast) ease, background-color var(--dur-fast) ease;
}
.bot-settings-auto-reply:hover {
  border-color: var(--color-accent-border);
  background: var(--color-surface-hover);
}
.bot-settings-auto-reply input {
  position: relative;
  order: 2;
  flex: 0 0 44px;
  appearance: none;
  width: 44px;
  height: 24px;
  margin: 2px 0 0 auto;
  padding: 3px;
  border: 1px solid var(--color-border-strong);
  border-radius: 999px;
  background: var(--color-surface);
  cursor: pointer;
  transition: background-color 200ms var(--ease-spring), border-color 200ms ease;
}
.bot-settings-auto-reply input::before {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--color-text-muted);
  content: '';
  transition: transform 220ms var(--ease-spring), background-color 180ms ease;
}
.bot-settings-auto-reply input:checked {
  border-color: var(--color-accent);
  background: var(--color-accent);
}
.bot-settings-auto-reply input:checked::before {
  transform: translateX(20px);
  background: var(--color-on-accent);
}
.bot-settings-auto-reply input:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 3px; }
.bot-settings-auto-reply input:disabled { opacity: 0.5; cursor: wait; }
.bot-settings-auto-reply span { display: grid; gap: 4px; }
.bot-settings-auto-reply strong { font-size: 14px; font-weight: 650; }
.bot-settings-auto-reply small { color: var(--color-text-secondary); font-size: 12px; line-height: 1.7; }

.bot-settings-fields { display: contents; }
.bot-settings-card { min-width: 0; }
.bot-settings-content.bot-settings-card { padding: 0; border: 0; background: var(--color-transparent); }
.bot-settings-card-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.bot-settings-card-heading label { color: var(--color-text); font-size: 14px; font-weight: 650; }
.bot-settings-count {
  flex-shrink: 0;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--color-surface-muted);
  border: 1px solid var(--color-border);
  color: var(--color-text-muted);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.bot-settings-count.is-invalid { color: var(--color-danger); border-color: var(--color-danger-border); background: var(--color-danger-soft); }
.bot-settings-hint { margin: 8px 0 12px; color: var(--color-text-secondary); font-size: 12px; line-height: 1.8; }

.bot-settings-card textarea,
.bot-settings-provider-card textarea,
.bot-settings-provider-card input:not([type="checkbox"]):not([type="radio"]) {
  display: block;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--color-border-strong);
  border-radius: 10px;
  background: var(--color-surface-muted);
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
  outline: none;
  transition: border-color var(--dur-fast) ease, box-shadow var(--dur-fast) ease, background-color var(--dur-fast) ease;
}
.bot-settings-card textarea {
  resize: vertical;
  min-height: 112px;
  font: 12px/1.8 ui-monospace, Consolas, monospace;
}
.bot-settings-provider-card textarea { resize: vertical; line-height: 1.65; }
.bot-settings-card textarea::placeholder,
.bot-settings-provider-card input::placeholder,
.bot-settings-provider-card textarea::placeholder { color: var(--color-text-faint); }
.bot-settings-card textarea:focus,
.bot-settings-provider-card input:focus,
.bot-settings-provider-card textarea:focus {
  background: var(--color-surface-raised);
  border-color: var(--color-focus);
  box-shadow: 0 0 0 3px var(--color-accent-soft);
}
.bot-settings-card textarea[aria-invalid="true"] { border-color: var(--color-danger); }
.bot-settings-card textarea:disabled,
.bot-settings-provider-card input:disabled,
.bot-settings-provider-card textarea:disabled { opacity: 0.6; cursor: wait; }

.bot-settings-field-error { margin: 8px 0 0; color: var(--color-danger); font-size: 12px; line-height: 1.75; }
.bot-settings-whitelist-note {
  margin-top: 18px;
  padding: 14px 16px;
  border: 1px solid var(--color-border);
  border-left: 3px solid var(--color-border-strong);
  border-radius: 10px;
  background: var(--color-surface-muted);
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 1.8;
}
.bot-settings-whitelist-note.is-enabled { border-left-color: var(--color-accent); }
.bot-settings-whitelist-note strong { color: var(--color-text); font-size: 12px; font-weight: 650; }
.bot-settings-whitelist-note p { margin: 5px 0; }
.bot-settings-whitelist-note span { color: var(--color-text-muted); font-size: 11px; }
.bot-settings-save-error { margin: 16px 0 0; color: var(--color-danger); font-size: 12px; line-height: 1.8; overflow-wrap: anywhere; }

/* Action Footer / Floating Dirty Bar */
.bot-settings-actions {
  position: relative;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-top: 24px;
  padding-top: 18px;
  border-top: 1px solid var(--color-border);
  transition: transform var(--dur-base) var(--ease-spring), box-shadow var(--dur-base) ease;
}
.bot-settings-actions.has-pending-changes {
  position: sticky;
  bottom: max(14px, env(safe-area-inset-bottom));
  padding: 13px 16px;
  border: 1px solid var(--color-accent-border);
  border-radius: 14px;
  background: var(--color-surface-glass);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  box-shadow: 0 14px 36px var(--color-shadow-lg);
}
.bot-settings-status { margin: 0; color: var(--color-text-muted); font-size: 12px; line-height: 1.65; overflow-wrap: anywhere; }
.bot-settings-status.is-dirty { color: var(--color-warning); font-weight: 600; }
.bot-settings-status.is-success { color: var(--color-success); font-weight: 600; }
.bot-settings-actions > div { display: flex; flex-shrink: 0; gap: 9px; }

.bot-settings-primary,
.bot-settings-secondary {
  padding: 9px 16px;
  border: 1px solid var(--color-border-strong);
  border-radius: 10px;
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--dur-fast) ease, border-color var(--dur-fast) ease, color var(--dur-fast) ease, transform var(--dur-fast) var(--ease-spring);
}
.bot-settings-primary {
  border-color: var(--color-accent);
  background: var(--color-accent);
  color: var(--color-on-accent);
}
.bot-settings-primary:hover:not(:disabled) { background: var(--color-accent-hover); transform: translateY(-1px); }
.bot-settings-secondary:hover:not(:disabled) { background: var(--color-surface-hover); border-color: var(--color-accent-border); color: var(--color-accent); }
.bot-settings-primary:disabled,
.bot-settings-secondary:disabled { opacity: 0.48; cursor: not-allowed; }
.bot-settings button:focus-visible,
.bot-settings summary:focus-visible,
.bot-settings-tab-panel:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }

.bot-settings-integration-note {
  padding-top: 14px;
  border-top: 1px solid var(--color-border);
  color: var(--color-text-secondary);
  font-size: 12px;
}
.bot-settings-integration-note summary { cursor: pointer; font-weight: 600; color: var(--color-text); }
.bot-settings-integration-note p { margin: 10px 0 0; font-size: 11px; line-height: 1.85; overflow-wrap: anywhere; }

/* Provider Studio */
.bot-settings-provider-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 18px; min-width: 0; }
.bot-settings-active-provider { display: grid; gap: 12px; }
.bot-settings-active-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.bot-settings-active-grid > label { display: grid; gap: 7px; color: var(--color-text-secondary); font-size: 12px; font-weight: 600; }

.provider-catalog { display: grid; gap: 14px; min-width: 0; }
.provider-catalog-controls,
.provider-fields-grid { display: grid; grid-template-columns: minmax(0, 0.72fr) minmax(0, 1.28fr); gap: 12px 14px; min-width: 0; }
.provider-catalog-controls > label,
.provider-fields-grid > label,
.provider-manual-model > label { display: grid; gap: 6px; min-width: 0; color: var(--color-text-secondary); font-size: 12px; font-weight: 600; }
.provider-catalog-preview,
.provider-callout {
  margin: 0;
  padding: 13px 15px;
  border: 1px solid var(--color-border);
  border-radius: 11px;
  background: var(--color-surface-muted);
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 1.8;
  overflow-wrap: anywhere;
}
.provider-callout {
  border-color: var(--color-warning-border);
  background: var(--color-warning-soft);
  color: var(--color-warning);
}
.provider-catalog-actions,
.provider-manual-model,
.provider-remove { display: flex; align-items: flex-end; flex-wrap: wrap; gap: 9px; }
.provider-catalog-actions > button,
.provider-remove > button { min-height: 36px; }

.provider-advanced {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface-muted);
  color: var(--color-text-secondary);
  font-size: 12px;
}
.provider-advanced > summary { cursor: pointer; color: var(--color-text); font-weight: 650; }
.provider-advanced > label:not(.bot-settings-clear-key) { display: grid; gap: 6px; margin-top: 6px; font-weight: 600; }
.provider-reference-models { display: flex; flex-wrap: wrap; gap: 6px; max-height: 160px; overflow: auto; }
.provider-reference-models button { max-width: 100%; overflow-wrap: anywhere; font-size: 11px; padding: 6px 10px; }
.provider-manual-model > label { flex: 1; }
.provider-remove { padding-top: 12px; border-top: 1px solid var(--color-border); }
.provider-remove > button:first-child { border-color: var(--color-danger-border); color: var(--color-danger); }
.provider-remove > button:first-child:hover:not(:disabled) { background: var(--color-danger-soft); }

/* Provider Selector List */
.bot-settings-provider-selector {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 5px;
  min-width: 0;
  padding-top: 12px;
  margin-top: 4px;
  border-top: 1px solid var(--color-border);
}
.bot-settings-provider-choice {
  display: grid;
  gap: 4px;
  width: 100%;
  min-width: 0;
  padding: 9px 11px;
  border: 1px solid var(--color-transparent);
  border-radius: 10px;
  background: var(--color-transparent);
  color: var(--color-text-secondary);
  text-align: left;
  font: inherit;
  cursor: pointer;
  transition: background-color var(--dur-fast) ease, border-color var(--dur-fast) ease;
}
.bot-settings-provider-choice:hover:not(:disabled) { background: var(--color-surface-hover); color: var(--color-text); }
.bot-settings-provider-choice.is-selected {
  border-color: var(--color-accent-border);
  background: var(--color-accent-soft);
  color: var(--color-text);
}
.bot-settings-provider-choice:disabled { opacity: 0.6; cursor: wait; }
.bot-settings-provider-choice-heading { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }
.bot-settings-provider-choice-heading strong { overflow-wrap: anywhere; font-size: 12px; font-weight: 650; }
.bot-settings-provider-choice-meta { display: flex; flex-wrap: wrap; gap: 4px 8px; color: var(--color-text-muted); font-size: 10px; }
.bot-settings-provider-choice-meta > span { white-space: nowrap; }
.bot-settings-current-badge {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-size: 9px;
  font-weight: 700;
}

.bot-settings-provider-card { display: grid; align-content: start; gap: 10px; min-width: 0; }
.bot-settings-provider-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding-bottom: 10px; }
.bot-settings-provider-heading p { margin: 0; color: var(--color-text-secondary); font-size: 12px; line-height: 1.75; }
.bot-settings-provider-state {
  flex-shrink: 0;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-size: 10px;
  font-weight: 600;
}
.bot-settings-provider-state.is-configured {
  border-color: var(--color-success-border);
  background: var(--color-success-soft);
  color: var(--color-success);
}
.bot-settings-provider-card > label:not(.bot-settings-clear-key),
.bot-settings-field-label { margin-top: 6px; color: var(--color-text-secondary); font-size: 12px; font-weight: 600; }
.bot-settings-clear-key {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--color-text-secondary);
  font-size: 12px;
  cursor: pointer;
}
.bot-settings-clear-key input { accent-color: var(--color-accent); }
.bot-settings-source-options { display: flex; flex-wrap: wrap; gap: 8px; }
.bot-settings-source-option {
  padding: 7px 13px;
  border: 1px solid var(--color-border-strong);
  border-radius: 9px;
  background: var(--color-surface-muted);
  color: var(--color-text-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--dur-fast) ease, border-color var(--dur-fast) ease, color var(--dur-fast) ease;
}
.bot-settings-source-option.is-selected {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-weight: 650;
}

/* Model Specification List */
.bot-settings-model-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
  padding-top: 14px;
  border-top: 1px solid var(--color-border);
}
.bot-settings-model-heading strong { font-size: 14px; color: var(--color-text); }
.bot-settings-provider-note { margin: 0; color: var(--color-text-muted); font-size: 11px; line-height: 1.75; }
.provider-model-tools { display: flex; align-items: center; gap: 10px; }
.provider-model-tools input { flex: 1; }
.provider-model-tools span { flex-shrink: 0; color: var(--color-text-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.bot-settings-model-list { display: grid; gap: 10px; max-height: 440px; overflow-y: auto; padding-right: 2px; scrollbar-width: thin; }
.bot-settings-model-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 8px 12px;
  align-items: start;
  padding: 14px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface-muted);
  cursor: pointer;
  transition: border-color var(--dur-fast) ease, background-color var(--dur-fast) ease;
}
.bot-settings-model-row:hover { border-color: var(--color-border-strong); background: var(--color-surface-hover); }
.bot-settings-model-row.is-selected { border-color: var(--color-accent); background: var(--color-accent-soft); }
.bot-settings-model-row input[type="radio"] { margin-top: 3px; accent-color: var(--color-accent); }
.bot-settings-model-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.bot-settings-model-main strong { font-size: 13px; color: var(--color-text); overflow-wrap: anywhere; }
.bot-settings-model-main code { font: 11px ui-monospace, Consolas, monospace; color: var(--color-text-muted); overflow-wrap: anywhere; }
.bot-settings-model-capabilities {
  grid-column: 2 / -1;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.bot-settings-model-capabilities > span {
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text-secondary);
  font-size: 11px;
  line-height: 1.4;
}
.provider-model-reference {
  grid-column: 2 / -1;
  display: grid;
  gap: 4px;
  padding: 9px 12px;
  border: 1px dashed var(--color-border-strong);
  border-radius: 9px;
  background: var(--color-surface);
  color: var(--color-text-secondary);
  font-size: 11px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.provider-model-reference strong { color: var(--color-text); font-weight: 650; }
.provider-model-remove {
  padding: 4px 10px;
  border: 1px solid var(--color-border-strong);
  border-radius: 8px;
  background: var(--color-surface);
  color: var(--color-text-secondary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.provider-model-remove:hover:not(:disabled) { border-color: var(--color-danger-border); background: var(--color-danger-soft); color: var(--color-danger); }
.bot-settings-empty-models {
  margin: 0;
  padding: 18px;
  border: 1px dashed var(--color-border-strong);
  border-radius: 12px;
  color: var(--color-text-muted);
  font-size: 12px;
  text-align: center;
}

@media (max-width: 900px) {
  .bot-settings-studio { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .bot-settings-sidebar { position: static; max-height: none; }
  .bot-settings-section-nav { display: flex; flex-wrap: wrap; gap: 6px; }
  .bot-settings-section-button { width: auto; }
  .bot-settings-provider-selector { display: flex; flex-wrap: wrap; gap: 6px; }
  .bot-settings-provider-choice { width: auto; min-width: 140px; flex: 1 1 150px; }
  .bot-settings-tab-panel { padding: 20px 18px; }
}
@media (max-width: 640px) {
  .bot-settings-tabs { width: 100%; justify-content: stretch; }
  .bot-settings-tab { flex: 1; padding: 0 10px; font-size: 12px; }
  .bot-settings-active-grid,
  .provider-catalog-controls,
  .provider-fields-grid { grid-template-columns: minmax(0, 1fr); }
  .bot-settings-actions { flex-direction: column; align-items: stretch; }
  .bot-settings-actions > div { justify-content: flex-end; }
  .provider-model-tools { flex-direction: column; align-items: stretch; }
  .bot-settings-model-row { grid-template-columns: auto minmax(0, 1fr); }
  .provider-model-remove { grid-column: 2; justify-self: start; }
}
</style>
