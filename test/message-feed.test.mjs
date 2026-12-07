import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { compileScript, parse } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'
import { createRenderer, createSSRApp, h, markRaw, nextTick, reactive } from 'vue'
import { getReceivedMessages, scrollMessageFeedToBottom } from '../frontend/utils/messages.js'

const componentUrl = new URL('../frontend/components/MessageFeed.vue', import.meta.url)
const source = await readFile(componentUrl, 'utf8')
const { descriptor, errors } = parse(source, { filename: 'MessageFeed.vue' })
assert.deepEqual(errors, [])
const compiled = compileScript(descriptor, { id: 'message-feed-regression', inlineTemplate: true })
const componentCode = compiled.content.replace(/(\bfrom\s*)(['"])([^'"]+)\2/g, (_, prefix, quote, specifier) => {
  const url = specifier === './AppSelect.vue' ? new URL('./helpers/app-select-fixture.mjs', import.meta.url).href
    : specifier.startsWith('.') ? new URL(specifier, componentUrl).href : import.meta.resolve(specifier)
  return `${prefix}${quote}${url}${quote}`
})
const { default: MessageFeed } = await import(`data:text/javascript;base64,${Buffer.from(componentCode).toString('base64')}`)

function message(id, at, content, overrides = {}) {
  const { payload, ...rest } = overrides
  return {
    id, source: 'reverse-ws', received_at: at, ...rest,
    payload: {
      post_type: 'message', message_type: 'private', self_id: 10001, user_id: 20001,
      message_id: id, sender: { user_id: 20001, nickname: '消息发送者' }, message: content, ...payload,
    },
  }
}

function renderFeed(items, selfId = '10001') {
  return renderToString(createSSRApp(MessageFeed, { items, selfId }))
}

test('The real message feed displays only received messages for the current account in chronological order', async () => {
  const items = [
    message('new', '2026-11-26T10:00:03Z', '最新群聊正文', {
      source: 'http-post', payload: { message_type: 'group', group_id: 30001, sender: { user_id: 20001, card: '群名片', nickname: '昵称' } },
    }),
    message('old', '2026-11-26T10:00:01Z', '最早私聊正文'),
    message('middle', '2026-11-26T10:00:02Z', '中间私聊正文'),
    message('preview', '2026-11-26T10:00:04Z', '不得展示模拟消息', { source: 'preview' }),
    message('other-account', '2026-11-26T10:00:05Z', '不得展示其他账号消息', { payload: { self_id: 99999 } }),
    message('missing-account', '2026-11-26T10:00:05Z', '不得展示账号不明消息', { payload: { self_id: null } }),
    message('notice', '2026-11-26T10:00:05Z', '不得展示通知', { payload: { post_type: 'notice' } }),
    message('heartbeat', '2026-11-26T10:00:05Z', '不得展示心跳', { payload: { post_type: 'meta_event', meta_event_type: 'heartbeat' } }),
    message('sent', '2026-11-26T10:00:05Z', '不得展示发送回显', { payload: { post_type: 'message_sent' } }),
    message('unknown-kind', '2026-11-26T10:00:05Z', '不得展示其他消息类型', { payload: { message_type: 'other' } }),
  ]
  const originalOrder = items.map(item => item.id)
  const html = await renderFeed(items)
  assert.ok(html.indexOf('最早私聊正文') < html.indexOf('中间私聊正文'))
  assert.ok(html.indexOf('中间私聊正文') < html.indexOf('最新群聊正文'))
  assert.doesNotMatch(html, /不得展示/)
  assert.match(html, /群聊/)
  assert.match(html, /私聊/)
  assert.match(html, /群 30001/)
  assert.match(html, /群名片/)
  assert.match(html, /QQ 20001/)
  assert.match(html, /datetime="2026-11-26T10:00:03\.000Z"/)
  assert.match(html, /3 条/)
  assert.deepEqual(items.map(item => item.id), originalOrder, 'Rendering must not reorder the shared dashboard event array.')
})

test('The real message feed safely escapes names and full multiline message contents', async () => {
  const content = '<script>alert("message")</script>\n  第二行保留空格\n' + '长消息'.repeat(2500) + '\n'
  const html = await renderFeed([message('unsafe', '2026-11-26T10:00:01Z', content, {
    payload: { sender: { nickname: '<img src=x onerror=alert(1)>', user_id: 20001 } },
  })])
  assert.match(html, /&lt;script&gt;alert\(&quot;message&quot;\)&lt;\/script&gt;/)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.doesNotMatch(html, /<script\b|<img\b/)
  assert.ok(html.includes('\n  第二行保留空格\n' + '长消息'.repeat(2500) + '\n'), 'Message contents must retain their full length and line breaks.')
})

test('Message segments and CQ strings become readable text without loading external media', async () => {
  const rows = getReceivedMessages([
    message('segments', '2026-11-26T10:00:01Z', [
      { type: 'text', data: { text: '第一行\n' } },
      { type: 'at', data: { qq: 'all' } },
      { type: 'image', data: { url: 'https://example.test/private-image' } },
      { type: 'file', data: { name: '资料.pdf' } },
      { type: 'record', data: { file: 'private-record' } },
      { type: 'reply', data: { id: 7 } },
    ]),
    message('cq', '2026-11-26T10:00:02Z', '你好[CQ:at,qq=12345][CQ:face,id=1]'),
  ], 10001)
  assert.equal(rows[0].text, '第一行\n@全体成员[图片][文件：资料.pdf][语音][回复]')
  assert.equal(rows[1].text, '你好@12345[表情]')
  const html = await renderFeed([message('segments-html', '2026-11-26T10:00:01Z', [
    { type: 'image', data: { url: 'https://example.test/private-image' } },
  ])])
  assert.match(html, /\[图片\]/)
  assert.doesNotMatch(html, /private-image|<img\b/)
})

test('The message feed offers one preview for every image, video and card without loading media', async () => {
  const item = message('previews', '2026-11-26T10:00:01Z', [
    { type: 'text', data: { text: '完整消息\n' } },
    { type: 'image', data: { url: 'https://example.test/private-image' } },
    { type: 'text', data: { text: '中间文字' } },
    { type: 'video', data: { file: 'video-token' } },
    { type: 'share', data: { title: '链接卡片', url: 'https://example.test/private-card' } },
    { type: 'image', data: { file: 'second-image' } },
  ])
  const rows = getReceivedMessages([item], '10001')
  assert.equal(rows[0].item, item, 'A preview must keep the original stored event for the backend lookup.')
  assert.deepEqual(rows[0].previews.map(segment => [segment.type, segment.index]), [['image', 1], ['video', 3], ['card', 4], ['image', 5]])
  const html = await renderFeed([item])
  assert.match(html, /class="message-feed-previews"/)
  assert.equal((html.match(/>预览图片<\/button>/g) || []).length, 2)
  assert.equal((html.match(/>预览视频<\/button>/g) || []).length, 1)
  assert.equal((html.match(/>预览卡片<\/button>/g) || []).length, 1)
  assert.doesNotMatch(html, /example\.test|<img\b|<video\b|<iframe\b/)
  const textOnly = await renderFeed([message('text', '2026-11-26T10:00:01Z', '纯文本')])
  assert.doesNotMatch(textOnly, /message-feed-preview/)
})

test('The real message feed has an accessible internal log and clear empty-account states', async () => {
  const item = message('private', '2026-11-26T10:00:01Z', '属于旧账号的消息')
  const unknown = await renderFeed([item], '')
  assert.match(unknown, /等待当前机器人账号/)
  assert.doesNotMatch(unknown, /属于旧账号的消息/)
  const empty = await renderFeed([item], '20002')
  assert.match(empty, /还没有收到消息/)
  assert.doesNotMatch(empty, /属于旧账号的消息/)
  assert.match(empty, /class="message-feed-scroll"/)
  assert.match(empty, /role="log"/)
  assert.match(empty, /aria-live="polite"/)
  assert.match(empty, /tabindex="0"/)
})

test('Message ordering falls back to OneBot event time and keeps invalid timestamps harmless', () => {
  const rows = getReceivedMessages([
    message('new', '2026-11-26T10:00:03Z', 'new'),
    message('old', 'invalid', 'old', { payload: { time: Date.parse('2026-11-26T10:00:01Z') / 1000 } }),
    message('unknown-time', 'invalid', 'unknown', { payload: { time: false } }),
  ], '10001')
  assert.deepEqual(rows.map(row => row.key), ['unknown-time', 'old', 'new'])
  assert.equal(rows[0].time, '时间未知')
  assert.equal(rows[0].datetime, undefined)
  assert.equal(rows[1].datetime, '2026-11-26T10:00:01.000Z')
  assert.deepEqual(getReceivedMessages(null, '10001'), [])
  assert.deepEqual(getReceivedMessages([], null), [])
})

test('Scrolling changes only the message viewport scrollTop', () => {
  const writes = []
  const element = new Proxy({}, {
    get(_, property) {
      assert.equal(property, 'scrollHeight', 'Scrolling must not inspect the page, ancestors, or scrolling methods.')
      return 900
    },
    set(_, property, value) {
      writes.push([property, value])
      return true
    },
  })
  scrollMessageFeedToBottom(element)
  scrollMessageFeedToBottom(null)
  assert.deepEqual(writes, [['scrollTop', 900]])
})

function mockRenderer() {
  const node = (type, text = '') => markRaw({ type, text, props: {}, children: [], parent: null, scrollTop: 0, scrollHeight: 0 })
  const remove = element => {
    if (!element.parent) return
    const siblings = element.parent.children
    const index = siblings.indexOf(element)
    if (index !== -1) siblings.splice(index, 1)
    element.parent = null
  }
  const renderer = createRenderer({
    createElement: type => node(type),
    createText: text => node('#text', text),
    createComment: text => node('#comment', text),
    setText: (element, text) => { element.text = text },
    setComment: (element, text) => { element.text = text },
    setElementText(element, text) { element.text = text; element.children = [] },
    patchProp: (element, name, _previous, value) => { element.props[name] = value },
    parentNode: element => element.parent,
    nextSibling(element) {
      const siblings = element.parent?.children || []
      return siblings[siblings.indexOf(element) + 1] || null
    },
    insert(element, parent, anchor = null) {
      remove(element)
      element.parent = parent
      const index = anchor ? parent.children.indexOf(anchor) : -1
      if (index < 0) parent.children.push(element)
      else parent.children.splice(index, 0, element)
    },
    remove,
  })
  return { renderer, container: node('root') }
}

function findViewport(node) {
  if (String(node.props.class || '').split(/\s+/).includes('message-feed-scroll')) return node
  for (const child of node.children) {
    const found = findViewport(child)
    if (found) return found
  }
  return null
}

function findAll(node, predicate) {
  return [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => findAll(child, predicate))]
}
const nodeText = node => node.text + node.children.map(nodeText).join('')

test('Message search combines text, sender and conversation filters without losing the source event', async t => {
  const privateItem = message('private-find', '2026-11-26T10:00:01Z', 'Invoice Alpha')
  const groupItem = message('group-find', '2026-11-26T10:00:02Z', 'Invoice Beta', {
    payload: { message_type: 'group', group_id: 30003, sender: { user_id: 20002, nickname: '群聊发送者' }, user_id: 20002 },
  })
  const hiddenItem = message('wrong-account', '2026-11-26T10:00:03Z', 'Invoice outsider', { payload: { self_id: 90009 } })
  const { renderer, container } = mockRenderer()
  const props = reactive({ items: [privateItem, groupItem, hiddenItem], selfId: '10001' })
  const app = renderer.createApp({ setup: () => () => h(MessageFeed, props) })
  app.mount(container)
  t.after(() => app.unmount())
  const search = () => findAll(container, node => node.type === 'input' && node.props.type === 'search')[0]
  const rows = () => findAll(container, node => node.type === 'li')
  const typeFilter = () => findAll(container, node => node.props['aria-label'] === '消息会话类型')[0]
  search().props.onInput({ target: { value: '  INVOICE  ' } })
  await nextTick()
  assert.equal(rows().length, 2)
  typeFilter().props.onChange({ target: { value: 'group' } })
  await nextTick()
  assert.equal(rows().length, 1)
  assert.match(nodeText(rows()[0]), /Invoice Beta/)
  search().props.onInput({ target: { value: '30003' } })
  await nextTick()
  assert.equal(rows().length, 1, 'Group IDs must be searchable.')
  search().props.onInput({ target: { value: '20002' } })
  await nextTick()
  assert.equal(rows().length, 1, 'Sender IDs must be searchable.')
  search().props.onInput({ target: { value: 'no-such-message' } })
  await nextTick()
  assert.equal(rows().length, 0)
  assert.match(nodeText(container), /没有匹配的消息/)
  findAll(container, node => node.props['aria-label'] === '清除消息筛选')[0].props.onClick()
  await nextTick()
  assert.equal(rows().length, 2)
  assert.equal(search().props.value, '')
  search().props.onInput({ target: { value: '群聊发送者' } })
  await nextTick()
  assert.equal(rows().length, 1)
  props.items.push(message('new-match', '2026-11-26T10:00:04Z', '群聊发送者的新消息'))
  await nextTick()
  assert.equal(rows().length, 2, 'Matching real-time messages must appear under the current filter.')
  props.selfId = '90009'
  await nextTick()
  assert.equal(search().props.value, '', 'An account switch clears stale filters.')
  assert.equal(rows().length, 1)
  assert.match(nodeText(rows()[0]), /Invoice outsider/)
  assert.deepEqual(props.items.slice(0, 3).map(item => item.id), ['private-find', 'group-find', 'wrong-account'])
})

test('Each message feed preview emits its original event and segment index', async t => {
  const item = message('previews', '2026-11-26T10:00:01Z', '开头[CQ:image,file=first]中间[CQ:video,file=video][CQ:share,title=链接卡片,url=https://example.test/card][CQ:image,file=second]')
  const previews = []
  const { renderer, container } = mockRenderer()
  const app = renderer.createApp(MessageFeed, { items: [item], selfId: '10001', onPreview: value => previews.push(value) })
  app.mount(container)
  t.after(() => app.unmount())
  const buttons = findAll(container, node => node.type === 'button')
  assert.equal(buttons.length, 4)
  for (const button of buttons) {
    assert.equal(button.props.type, 'button')
    button.props.onClick()
  }
  assert.deepEqual(previews.map(value => value.segmentIndex), [1, 3, 4, 5])
  assert.ok(previews.every(value => value.item === item))
  await nextTick()
})

test('The real message feed follows the bottom on mount, large updates, account switches and viewport resize', async t => {
  const originalObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  const observers = []
  class MockResizeObserver {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this) }
    observe(element) { this.element = element }
    disconnect() { this.disconnected = true }
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: MockResizeObserver })
  t.after(() => {
    if (originalObserver) Object.defineProperty(globalThis, 'ResizeObserver', originalObserver)
    else delete globalThis.ResizeObserver
  })
  const { renderer, container } = mockRenderer()
  container.scrollTop = 41
  const props = reactive({ items: [message('first', '2026-11-26T10:00:01Z', '初始消息')], selfId: '10001' })
  const app = renderer.createApp({ setup: () => () => h(MessageFeed, props) })
  let mounted = false
  t.after(() => { if (mounted) app.unmount() })
  app.mount(container)
  mounted = true
  const viewport = findViewport(container)
  assert.ok(viewport)
  viewport.scrollHeight = 300
  await nextTick()
  await nextTick()
  assert.equal(viewport.scrollTop, 300, 'Mount must scroll only the internal viewport after rendering.')

  viewport.scrollTop = 10
  viewport.scrollHeight = 9000
  props.items.unshift(...Array.from({ length: 99 }, (_, index) => message(`bulk-${index}`, '2026-11-26T10:01:00Z', `新消息${index}`)))
  await nextTick()
  await nextTick()
  assert.equal(viewport.scrollTop, 9000, 'A burst of new messages must leave the newest content visible.')

  props.items.push(message('other-account', '2026-11-26T10:02:00Z', '切换后的账号消息', { payload: { self_id: 20002 } }))
  props.selfId = '20002'
  viewport.scrollHeight = 180
  await nextTick()
  await nextTick()
  assert.equal(viewport.scrollTop, 180, 'Changing accounts must follow the new account content.')

  assert.equal(observers.length, 1)
  assert.equal(observers[0].element, viewport)
  viewport.scrollTop = 0
  viewport.scrollHeight = 420
  observers[0].callback([{ target: viewport }])
  await nextTick()
  await nextTick()
  assert.equal(viewport.scrollTop, 420, 'Resizing the viewport must preserve following the latest message.')
  assert.equal(container.scrollTop, 41, 'No update may move the page or an ancestor container.')
  app.unmount()
  mounted = false
  assert.equal(observers[0].disconnected, true, 'Unmount must release the resize observer.')
})
