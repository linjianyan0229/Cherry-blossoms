import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { compileScript, parse } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'
import { createSSRApp, defineComponent, h } from 'vue'
import { getGatewayPresentation } from '../frontend/utils/gateway.js'

// Compile the real sidebar so this checks its text and class bindings, while
// keeping unrelated Element Plus controls out of the gateway-status fixture.
const source = await readFile(new URL('../frontend/components/AppSidebar.vue', import.meta.url), 'utf8')
const { descriptor, errors } = parse(source, { filename: 'AppSidebar.vue' })
assert.deepEqual(errors, [])
const compiled = compileScript(descriptor, { id: 'gateway-sidebar-regression', inlineTemplate: true })
const componentCode = compiled.content.replace(/(\bfrom\s*)(['"])([^'"]+)\2/g,
  (_, prefix, quote, specifier) => `${prefix}${quote}${import.meta.resolve(specifier)}${quote}`)
const { default: AppSidebar } = await import(`data:text/javascript;base64,${Buffer.from(componentCode).toString('base64')}`)
const ControlStub = defineComponent({
  inheritAttrs: false,
  setup(_, { slots }) { return () => h('span', slots.default?.()) },
})
const NavigationItemStub = defineComponent({
  props: ['index'],
  setup(props, { slots }) { return () => h('span', { 'data-navigation': props.index }, slots.default?.()) },
})

async function renderSidebar(bot, stateConfirmed = true) {
  const gatewayStatus = getGatewayPresentation(bot, stateConfirmed)
  const app = createSSRApp(AppSidebar, {
    gatewayStatus,
    connected: stateConfirmed && bot.status === 'connected',
    selfId: bot.self_id || '',
  })
  for (const name of ['ElMenu', 'ElIcon', 'ElAvatar', 'ElTooltip', 'ElButton']) {
    app.component(name, ControlStub)
  }
  app.component('ElMenuItem', NavigationItemStub)
  return { html: await renderToString(app), gatewayStatus }
}

function classesFor(html, name) {
  const match = html.match(new RegExp(`class="([^"]*\\b${name}\\b[^"]*)"`))
  assert.ok(match, `The real sidebar must render ${name}.`)
  return new Set(match[1].split(/\s+/))
}

function assertStatusClasses(html, { online, offline }) {
  for (const name of ['gateway-mini', 'status-pip']) {
    const classes = classesFor(html, name)
    assert.equal(classes.has('online'), online, `${name} online class must match the gateway status.`)
    assert.equal(classes.has('offline'), offline, `${name} offline class must match the gateway status.`)
  }
}

test('The sidebar includes system updates alongside overview, logs, bot settings and setup', async () => {
  const { html } = await renderSidebar({ status: 'connected', self_id: '10001', account_online: true })
  assert.deepEqual([...html.matchAll(/data-navigation="([^"]+)"/g)].map(match => match[1]), ['overview', 'logs', 'settings', 'setup', 'updates'])
  assert.match(html, /工作台/)
  assert.match(html, /运行日志/)
  assert.match(html, /机器人设置/)
  assert.match(html, /接入配置/)
  assert.match(html, /系统更新/)
  assert.doesNotMatch(html, /事件流|nav-count|data-navigation="events"/)
})

test('The real sidebar renders an offline QQ account without green gateway indicators', async () => {
  const { html, gatewayStatus } = await renderSidebar({
    status: 'connected', self_id: '10001', api_available: true, account_online: false, account_good: true,
  })
  assert.equal(gatewayStatus.label, 'QQ 账号已离线')
  assert.equal(gatewayStatus.value, '账号离线')
  assertStatusClasses(html, { online: false, offline: true })
  assert.match(html, /QQ 账号已离线/)
  assert.doesNotMatch(html, /网关已连接/)
  assert.match(html, /QQ 10001/, 'The offline account identity must remain visible while its transport is connected.')
})

test('The real sidebar switches status classes and labels as account and connection state change', async t => {
  const connectedBot = { status: 'connected', self_id: '10001', api_available: true }
  const scenarios = [
    { name: 'offline', bot: { ...connectedBot, account_online: false }, confirmed: true, online: false, offline: true },
    { name: 'back online', bot: { ...connectedBot, account_online: true }, confirmed: true, online: true, offline: false },
    { name: 'account unknown', bot: { ...connectedBot, account_online: null }, confirmed: true, online: false, offline: false },
    { name: 'waiting for synchronization', bot: { ...connectedBot, account_online: true }, confirmed: false, online: false, offline: false },
    { name: 'transport disconnected', bot: { ...connectedBot, status: 'disconnected', account_online: true }, confirmed: true, online: false, offline: true },
    { name: 'disconnected transport takes priority over old account status', bot: { ...connectedBot, status: 'disconnected', account_online: false }, confirmed: true, online: false, offline: true },
    { name: 'back online again', bot: { ...connectedBot, account_online: true }, confirmed: true, online: true, offline: false },
  ]
  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const { html, gatewayStatus } = await renderSidebar(scenario.bot, scenario.confirmed)
      assertStatusClasses(html, scenario)
      assert.ok(html.includes(gatewayStatus.label), `The sidebar must show the ${scenario.name} label from the shared presentation.`)
      if (scenario.name === 'waiting for synchronization') assert.match(html, /状态待同步/)
      if (!scenario.online) assert.doesNotMatch(html, /网关已连接/)
    })
  }
})
