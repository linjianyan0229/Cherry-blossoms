import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { compileScript, parse } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'
import { createRenderer, createSSRApp, h, markRaw, nextTick, reactive } from 'vue'

const componentUrl = new URL('../frontend/components/EventMessageDetail.vue', import.meta.url)
const source = await readFile(componentUrl, 'utf8')
const { descriptor, errors } = parse(source, { filename: 'EventMessageDetail.vue' })
assert.deepEqual(errors, [])
const compiled = compileScript(descriptor, { id: 'event-message-detail-regression', inlineTemplate: true })
const componentCode = compiled.content.replace(/(\bfrom\s*)(['"])([^'"]+)\2/g, (_, prefix, quote, specifier) => {
  const url = specifier.startsWith('.') ? new URL(specifier, componentUrl).href : import.meta.resolve(specifier)
  return `${prefix}${quote}${url}${quote}`
})
const { default: EventMessageDetail } = await import(`data:text/javascript;base64,${Buffer.from(componentCode).toString('base64')}`)

const Viewer = { props: ['urlList', 'initialIndex'], emits: ['close'], setup: props => () => h('aside', { class: 'image-viewer-fixture', 'data-images': props.urlList.join('|'), 'data-index': props.initialIndex }) }
const event = (id, message) => ({ id, source: 'reverse-ws', payload: { post_type: 'message', message_type: 'group', message } })
const image = (data = {}) => ({ type: 'image', data })
const video = (data = {}) => ({ type: 'video', data })
const text = value => ({ type: 'text', data: { text: value } })
const render = (item, extra = {}) => renderToString(createSSRApp(EventMessageDetail, { item, ...extra }).component('el-image-viewer', Viewer))
const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await nextTick() }

function rendererFixture(item, extra = {}) {
  const node = (type, text = '') => markRaw({ type, text, props: {}, children: [], parent: null })
  const remove = element => {
    const siblings = element.parent?.children
    if (siblings) {
      const index = siblings.indexOf(element)
      if (index >= 0) siblings.splice(index, 1)
    }
    element.parent = null
  }
  const renderer = createRenderer({
    createElement: type => node(type), createText: text => node('#text', text), createComment: text => node('#comment', text),
    setText: (element, text) => { element.text = text }, setComment: (element, text) => { element.text = text },
    setElementText: (element, text) => { element.text = text; element.children = [] },
    patchProp: (element, name, _previous, value) => { element.props[name] = value },
    parentNode: element => element.parent,
    nextSibling(element) { const siblings = element.parent?.children || []; return siblings[siblings.indexOf(element) + 1] || null },
    insert(element, parent, anchor = null) { remove(element); element.parent = parent; const index = anchor ? parent.children.indexOf(anchor) : -1; if (index < 0) parent.children.push(element); else parent.children.splice(index, 0, element) },
    remove,
  })
  const props = reactive({ item, ...extra })
  const app = renderer.createApp({ setup: () => () => h(EventMessageDetail, props) }).component('el-image-viewer', Viewer)
  const container = node('root')
  app.mount(container)
  return { props, app, container }
}
function all(node, predicate) { return [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => all(child, predicate))] }
const byType = (node, type) => all(node, item => item.type === type)
const content = node => node.text + node.children.map(content).join('')
function mockFetch(t) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = (url, options) => new Promise((resolve, reject) => calls.push({ url, options, resolve, reject }))
  t.after(() => { globalThis.fetch = original })
  return calls
}
function success(call, data) { call.resolve({ ok: true, status: 200, json: async () => data }) }

test('Event detail renders message text, images and video in original order with a safe preview and native video controls', async () => {
  const html = await render(event('media', [text('文字在前\n保留换行'), image({ url: 'https://media.example/image.png' }), text('中间文字'), video({ url: 'https://media.example/video.mp4', thumb: 'https://media.example/poster.jpg' }), { type: 'at', data: { qq: 'all' } }]))
  assert.ok(html.indexOf('文字在前\n保留换行') < html.indexOf('<img'))
  assert.ok(html.indexOf('<img') < html.indexOf('中间文字'))
  assert.ok(html.indexOf('中间文字') < html.indexOf('<video'))
  assert.match(html, /aria-label="查看图片大图"/)
  assert.match(html, /src="https:\/\/media.example\/image.png"/)
  assert.match(html, /<video[^>]*controls[^>]*playsinline[^>]*preload="metadata"/)
  assert.match(html, /poster="https:\/\/media.example\/poster.jpg"/)
  assert.match(html, /@全体成员/)
  assert.doesNotMatch(html, /autoplay|<iframe|<script/)
})

test('CQ media and unsafe or missing URLs preserve readable placeholders without injecting HTML', async () => {
  const html = await render(event('unsafe', '<script>alert(1)</script>[CQ:image,url=javascript:alert(1)][CQ:video,file=file:///private/video.mp4][CQ:image,url=https://media.example/a.png?x=1&amp;y=2]'))
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(html, /消息未提供可预览的图片链接/)
  assert.match(html, /消息未提供可预览的视频链接/)
  assert.match(html, /src="https:\/\/media.example\/a.png\?x=1&amp;y=2"/)
  assert.doesNotMatch(html, /javascript:|file:\/\/|<script>|src="data:/)
})

test('Image buttons open the full-size viewer with the correct image index', async t => {
  const fixture = rendererFixture(event('preview', [image({ url: 'https://media.example/first.png' }), image({ url: 'https://media.example/second.png' })]))
  t.after(() => fixture.app.unmount())
  const images = byType(fixture.container, 'button').filter(item => item.props.class === 'detail-image-button')
  assert.equal(images.length, 2)
  images[1].props.onClick()
  await nextTick()
  const viewer = byType(fixture.container, 'aside')[0]
  assert.ok(viewer)
  assert.equal(viewer.props['data-index'], 1)
  assert.equal(viewer.props['data-images'], 'https://media.example/first.png|https://media.example/second.png')
})

test('Media without direct URLs resolves through the authenticated event-scoped endpoint and caps concurrent requests', async t => {
  const calls = mockFetch(t)
  const fixture = rendererFixture(event('event/id', Array.from({ length: 6 }, (_, index) => image({ file: `file-${index}` }))))
  t.after(() => fixture.app.unmount())
  assert.equal(calls.length, 3)
  assert.equal(calls[0].url, '/api/events/event%2Fid/media?segment=0')
  assert.equal(calls[0].options.credentials, 'same-origin')
  assert.equal(calls[0].options.cache, 'no-store')
  assert.ok(calls[0].options.signal instanceof AbortSignal)
  success(calls[0], { type: 'image', url: 'https://media.example/resolved.png' })
  await flush()
  assert.equal(calls.length, 4)
  assert.equal(byType(fixture.container, 'img')[0].props.src, 'https://media.example/resolved.png')
  fixture.app.unmount()
  assert.ok(calls.slice(1).every(call => call.options.signal.aborted))
})

test('A failed direct image is recoverable by resolving its file ID again', async t => {
  const calls = mockFetch(t)
  const fixture = rendererFixture(event('refresh-image', [image({ file: 'received-file', url: 'https://media.example/expired.png' })]))
  t.after(() => fixture.app.unmount())
  assert.equal(calls.length, 0, 'Direct links should load without additional gateway calls.')
  byType(fixture.container, 'img')[0].props.onError()
  await nextTick()
  assert.match(content(fixture.container), /图片加载失败/)
  const retry = byType(fixture.container, 'button').find(item => item.props.class === 'detail-media-retry')
  assert.ok(retry)
  retry.props.onClick()
  assert.equal(calls.length, 1)
  success(calls[0], { type: 'image', url: 'https://media.example/fresh.png' })
  await flush()
  assert.equal(byType(fixture.container, 'img')[0].props.src, 'https://media.example/fresh.png')
})

test('Switching details aborts media requests and ignores stale responses', async t => {
  const calls = mockFetch(t)
  const fixture = rendererFixture(event('old', [video({ file: 'old-video' })]))
  t.after(() => fixture.app.unmount())
  assert.equal(calls.length, 1)
  fixture.props.item = event('new', [text('新消息'), image({ url: 'https://media.example/new.png' })])
  await nextTick()
  assert.ok(calls[0].options.signal.aborted)
  success(calls[0], { type: 'video', url: 'https://media.example/stale.mp4' })
  await flush()
  assert.match(content(fixture.container), /新消息/)
  assert.equal(byType(fixture.container, 'img')[0].props.src, 'https://media.example/new.png')
  assert.equal(byType(fixture.container, 'video').length, 0)
})

test('Resolver failures and invalid media responses display fixed errors without exposing private URLs', async t => {
  const calls = mockFetch(t)
  const fixture = rendererFixture(event('invalid', [image({ file: 'private-file' }), video({ file: 'private-video' })]))
  t.after(() => fixture.app.unmount())
  success(calls[0], { type: 'video', url: 'https://private.example/image?secret=sensitive' })
  calls[1].resolve({ ok: false, status: 503, json: async () => ({ error: 'https://private.example?secret=sensitive' }) })
  await flush()
  assert.match(content(fixture.container), /网关未返回可预览的媒体链接/)
  assert.match(content(fixture.container), /网关暂不可用/)
  assert.doesNotMatch(content(fixture.container), /private.example|sensitive/)
  assert.equal(byType(fixture.container, 'img').length, 0)
  assert.equal(byType(fixture.container, 'video').length, 0)
})

test('Single-segment previews render only the selected media or card without unrelated message content or JSON', async () => {
  const item = event('mixed-preview', [
    text('无关正文不得进入单项预览'), image({ url: 'https://media.example/image.png' }),
    { type: 'json', data: { data: JSON.stringify({ app: 'com.tencent.miniapp_01', private_secret: 'never-display-raw-json', meta: { detail_1: { title: '小程序标题', desc: '小程序说明', preview: 'https://media.example/card.png', qqdocurl: 'https://miniapp.example/page' } } }) } },
    video({ url: 'https://media.example/video.mp4' }),
  ])
  const cardHtml = await render(item, { segmentIndex: 2 })
  assert.match(cardHtml, /小程序标题/)
  assert.match(cardHtml, /小程序说明/)
  assert.match(cardHtml, /src="https:\/\/media.example\/card.png"/)
  assert.match(cardHtml, /href="https:\/\/miniapp.example\/page"/)
  assert.doesNotMatch(cardHtml, /无关正文|never-display-raw-json|private_secret|image.png|<video|<pre|<iframe/)
  const videoHtml = await render(item, { initialSegmentIndex: 3 })
  assert.match(videoHtml, /<video/)
  assert.doesNotMatch(videoHtml, /无关正文|小程序标题|<img/)
  const missingHtml = await render(item, { segmentIndex: 99 })
  assert.match(missingHtml, /此内容暂不可用/)
  assert.doesNotMatch(missingHtml, /无关正文|小程序标题/)
})

test('Unsupported JSON/XML cards show friendly fallbacks while unsafe card fields cannot create active HTML', async () => {
  const html = await render(event('safe-cards', [
    { type: 'json', data: { data: '{private-invalid-json' } },
    { type: 'xml', data: { data: '<!DOCTYPE x [<!ENTITY x SYSTEM "file:///private">]><msg><title>&x;</title></msg>' } },
    { type: 'share', data: { title: '<img src=x onerror=alert(1)>分享标题', content: '<script>alert(2)</script>说明', url: 'javascript:alert(3)', image: 'data:image/svg+xml,bad' } },
  ]))
  assert.equal((html.match(/卡片暂不可用/g) || []).length, 2)
  assert.match(html, /分享标题/)
  assert.match(html, /说明/)
  assert.doesNotMatch(html, /private-invalid-json|DOCTYPE|ENTITY|file:\/\/|<script|onerror|javascript:|data:image|<iframe|<pre/)
})

test('Selecting a different media segment aborts its request and fetches only the newly selected segment', async t => {
  const calls = mockFetch(t)
  const fixture = rendererFixture(event('segment-switch', [image({ file: 'image-one' }), video({ file: 'video-two' })]), { segmentIndex: 0 })
  t.after(() => fixture.app.unmount())
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /segment=0$/)
  fixture.props.segmentIndex = 1
  await nextTick()
  assert.equal(calls.length, 2)
  assert.ok(calls[0].options.signal.aborted)
  assert.match(calls[1].url, /segment=1$/)
  success(calls[1], { type: 'video', url: 'https://media.example/selected.mp4' })
  success(calls[0], { type: 'image', url: 'https://media.example/stale.png' })
  await flush()
  assert.equal(byType(fixture.container, 'img').length, 0)
  assert.equal(byType(fixture.container, 'video')[0].props.src, 'https://media.example/selected.mp4')
})
