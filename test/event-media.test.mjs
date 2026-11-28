import assert from 'node:assert/strict'
import test from 'node:test'
import {
  eventAvatar, eventMessageSegments, eventPreviewSegments, safeMediaUrl,
} from '../frontend/utils/event-media.js'

function event(message, overrides = {}) {
  return {
    id: 17,
    source: 'reverse-ws',
    payload: {
      post_type: 'message', message_type: 'private', user_id: 20002,
      sender: { user_id: 20002, nickname: '发送者' }, message, ...overrides,
    },
  }
}

test('Event avatars use the sender for private chats and group plus sender for group chats', () => {
  assert.deepEqual(eventAvatar(event('hi')), {
    primary: 'https://q.qlogo.cn/headimg_dl?dst_uin=20002&spec=100&img_type=jpg',
    secondary: '', label: '发送者', isGroup: false,
  })
  const group = event('hi', { message_type: 'group', group_id: '30003', group_name: '樱花群' })
  assert.deepEqual(eventAvatar(group), {
    primary: 'https://p.qlogo.cn/gh/30003/30003/100',
    secondary: 'https://q.qlogo.cn/headimg_dl?dst_uin=20002&spec=100&img_type=jpg',
    label: '樱花群', isGroup: true,
  })
  assert.equal(eventAvatar(event('hi', { user_id: null })).primary, eventAvatar(event('hi')).primary)
  assert.equal(eventAvatar(group.payload).primary, eventAvatar(group).primary, 'Raw payloads are supported as well as stored event wrappers.')
})

test('Avatar URLs are constructed only from canonical positive numeric identifiers', () => {
  const invalid = [' 123', '123 ', '12?url=x', 'https://example.test', '-1', '1e3', '1.5', '0', '001', '1'.repeat(33), '', null, true, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]
  for (const id of invalid) {
    const item = event('', { user_id: id, sender: { user_id: id }, message_type: 'group', group_id: id })
    assert.equal(eventAvatar(item).primary, '', `Invalid group identifier: ${String(id)}`)
    assert.equal(eventAvatar(item).secondary, '', `Invalid sender identifier: ${String(id)}`)
  }
  assert.match(eventAvatar(event('', { user_id: '12345678901234567890' })).primary, /dst_uin=12345678901234567890&/)
  assert.match(eventAvatar(event('', { user_id: '1'.repeat(32) })).primary, new RegExp(`dst_uin=${'1'.repeat(32)}&`))
  assert.deepEqual(eventAvatar(null), { primary: '', secondary: '', label: '未知来源', isGroup: false })
})

test('Media URLs allow only absolute HTTP(S) without credentials, ambiguous authorities or control characters', () => {
  assert.equal(safeMediaUrl('https://example.test/image?a=1&b=2'), 'https://example.test/image?a=1&b=2')
  assert.equal(safeMediaUrl(' http://example.test/video.mp4 '), 'http://example.test/video.mp4')
  assert.equal(safeMediaUrl('HTTPS://EXAMPLE.TEST/image'), 'https://example.test/image')
  const invalid = [
    'javascript:alert(1)', 'data:image/png;base64,abc', 'file:///tmp/image.png', 'blob:https://example.test/id',
    '//example.test/image', '/image', 'https:example.test/image', 'https:\\example.test/image',
    'https://user:secret@example.test/image', 'https://user@example.test/image', 'https://@example.test/image',
    'https://example.test\\@other.test/image', 'https://example.test/\nimage', 'https://example.test/\timage',
    'https://example.test/\u007fimage', 'https://', '', null, {}, 123,
    'https:///missing-authority', 'https:////missing-authority', 'http:///missing-authority',
  ]
  for (const value of invalid) assert.equal(safeMediaUrl(value), '', `Unsafe URL: ${String(value)}`)
})

test('Preview segments include images, videos and safely parsed QQ JSON cards without changing original indexes', () => {
  const miniapp = { app: 'com.tencent.miniapp_01', meta: { detail_1: {
    title: '哔哩哔哩', desc: '视频标题与简介', preview: 'https://media.example/bilibili.jpg', qqdocurl: 'https://b23.tv/example',
  } }, private_marker: 'raw-json-not-for-display' }
  const item = event([
    { type: 'text', data: { text: '前文' } },
    { type: 'image', data: { url: 'https://media.example/a.jpg' } },
    { type: 'json', data: { data: JSON.stringify(miniapp) } },
    { type: 'video', data: { file: 'opaque-video' } },
  ])
  const preview = eventPreviewSegments(item)
  assert.deepEqual(preview.map(segment => [segment.index, segment.type]), [[1, 'image'], [2, 'card'], [3, 'video']])
  assert.equal(preview[1].originalType, 'json')
  assert.equal(preview[1].label, '卡片')
  assert.deepEqual(preview[1].card, {
    title: '哔哩哔哩', description: '视频标题与简介', image: 'https://media.example/bilibili.jpg', url: 'https://b23.tv/example', source: 'QQ 小程序', available: true,
  })
  assert.equal(eventMessageSegments(item)[2].type, 'json', 'Original segment types must remain available for raw event inspection.')
  assert.equal(eventMessageSegments(item)[2].previewType, 'card')
})

test('QQ news, share links and music cards expose only readable known fields and safe URLs', () => {
  const cards = eventPreviewSegments(event([
    { type: 'json', data: { data: { app: 'com.tencent.structmsg', meta: { news: { title: '新闻标题', desc: '新闻摘要', preview: 'https://media.example/news.jpg', jumpUrl: 'https://news.example/article', tag: '新闻来源' } } } } },
    { type: 'share', data: { title: '分享标题', content: '分享说明', image: 'https://media.example/share.jpg', url: 'https://share.example/page' } },
    { type: 'music', data: { title: '音乐标题', content: '歌手', image: 'https://media.example/music.jpg', url: 'https://music.example/song', audio: 'javascript:alert(1)' } },
    { type: 'json', data: { data: { app: { toString: 'invalid' }, meta: { news: [{ title: '数组新闻', jump_url: 'https://news.example/list' }] } } } },
  ]))
  assert.deepEqual(cards.map(segment => segment.card.title), ['新闻标题', '分享标题', '音乐标题', '数组新闻'])
  assert.equal(cards[0].card.source, '新闻来源')
  assert.equal(cards[1].card.description, '分享说明')
  assert.equal(cards[2].card.source, '音乐分享')
  assert.equal(cards[3].card.url, 'https://news.example/list')
  assert.equal(cards[2].card.audio, undefined, 'Cards must never create active audio, iframe or script content.')
})

test('XML cards extract a bounded title, summary, image, source and link without resolving XML entities', () => {
  const xml = '<msg action="web" url="https://news.example/article?a=1&amp;b=2" brief="备用标题"><item><picture cover="https://media.example/picture.jpg"/><title><![CDATA[真实标题]]></title><summary>新闻 &amp; 摘要</summary><source name="卡片来源"/></item></msg>'
  const card = eventPreviewSegments(event([{ type: 'xml', data: { data: xml } }]))[0].card
  assert.deepEqual(card, { title: '真实标题', description: '新闻 & 摘要', image: 'https://media.example/picture.jpg', url: 'https://news.example/article?a=1&b=2', source: '卡片来源', available: true })
  const forbidden = '<!DOCTYPE msg [<!ENTITY secret SYSTEM "file:///private">]><msg><title>&secret;</title></msg>'
  assert.equal(eventPreviewSegments(event([{ type: 'xml', data: { data: forbidden } }]))[0].card.available, false)
  const unsafe = eventPreviewSegments(event([{ type: 'xml', data: { data: '<msg url="javascript:alert(1)"><title>&lt;img src=x onerror=alert(1)&gt;安全标题</title><picture cover="data:image/png;base64,abc"/></msg>' } }]))[0].card
  assert.equal(unsafe.title, '安全标题')
  assert.equal(unsafe.url, '')
  assert.equal(unsafe.image, '')
})

test('Malformed, oversized and unsupported cards yield a friendly unavailable card without raw data in its display model', () => {
  const samples = [
    { type: 'json', data: { data: '{not-json-secret-value' } },
    { type: 'json', data: { data: JSON.stringify({ unknown_secret: 'must-not-be-display-text' }) } },
    { type: 'json', data: { data: '{' + ' '.repeat(262144) + '}' } },
    { type: 'xml', data: { data: '<unknown>must-not-be-display-text</unknown>' } },
  ]
  for (const segment of eventPreviewSegments(event(samples))) {
    assert.equal(segment.card.available, false)
    assert.equal(segment.card.title, '卡片暂不可用')
    assert.doesNotMatch(JSON.stringify(segment.card), /secret|must-not|unknown/)
  }
})

test('Structured segments retain order, original indexes, text whitespace, media metadata and original data', () => {
  const original = [
    { type: 'text', data: { text: '  第一行\n&#91;保留 JSON 原文&#93;\n' } },
    null,
    { type: 'image', data: { file: 'opaque-image-token', url: 'https://example.test/image.jpg' } },
    { type: 'video', data: { file: 'https://example.test/video.mp4', thumb: 'https://example.test/poster.jpg' } },
    { type: 'record', data: { url: 'https://example.test/audio.mp3' } },
    { type: 'file', data: { url: 'https://example.test/document', name: '资料.pdf' } },
    { type: 'at', data: { qq: 'all' } },
    { type: 'face', data: { id: 1 } },
    { type: 'new_type', data: { value: 2 } },
  ]
  const saved = structuredClone(original)
  const segments = eventMessageSegments(event(original))
  assert.deepEqual(segments.map(segment => segment.type), ['text', 'image', 'video', 'record', 'file', 'at', 'face', 'new_type'])
  assert.deepEqual(segments.map(segment => segment.index), [0, 2, 3, 4, 5, 6, 7, 8])
  assert.equal(segments[0].text, original[0].data.text)
  assert.equal(segments[1].src, 'https://example.test/image.jpg')
  assert.equal(segments[1].data.file, 'opaque-image-token')
  assert.equal(segments[1].canResolve, true)
  assert.equal(segments[2].src, 'https://example.test/video.mp4')
  assert.equal(segments[2].poster, 'https://example.test/poster.jpg')
  assert.equal(segments[3].src, 'https://example.test/audio.mp3')
  assert.equal(segments[4].label, '文件：资料.pdf')
  assert.equal(segments[5].label, '@全体成员')
  assert.equal(segments[6].label, '表情')
  assert.equal(segments[7].label, '消息段：new_type')
  assert.deepEqual(original, saved, 'Normalization must not mutate the shared event payload.')
  assert.deepEqual(eventPreviewSegments(event(original)).map(segment => segment.index), [2, 3])
})

test('CQ parsing decodes entities exactly once and counts every text and CQ segment for proxy indexes', () => {
  const raw = '开头&#91;字&#93;&amp;#91;\n[CQ:at,qq=12345][CQ:image,file=opaque&#44;id,url=https://example.test/p?a=1&amp;b=2][CQ:video,file=https://example.test/v?token=a=b,cover=https://example.test/c&#44;d.jpg]结尾&#44;'
  const segments = eventMessageSegments(event(raw))
  assert.deepEqual(segments.map(segment => [segment.type, segment.index]), [['text', 0], ['at', 1], ['image', 2], ['video', 3], ['text', 4]])
  assert.equal(segments[0].text, '开头[字]&#91;\n')
  assert.equal(segments[1].label, '@12345')
  assert.equal(segments[2].data.file, 'opaque,id')
  assert.equal(segments[2].src, 'https://example.test/p?a=1&b=2')
  assert.equal(segments[3].src, 'https://example.test/v?token=a=b')
  assert.equal(segments[3].poster, 'https://example.test/c,d.jpg')
  assert.equal(segments[4].text, '结尾,')
  assert.deepEqual(eventPreviewSegments(event(raw)).map(segment => segment.index), [2, 3])
  assert.equal(eventMessageSegments(event('&#91;CQ:image,url=https://example.test/x&#93;'))[0].type, 'text', 'Escaped text must never become an active CQ segment after decoding.')
})

test('Unknown CQ segments and invalid syntax cannot shift later media indexes or create unsafe media URLs', () => {
  const segments = eventMessageSegments(event('x[CQ:unknown,flag][CQ:,bad][CQ:image,file=token,url=javascript:alert(1)][CQ:video,url=data:video/mp4;base64,poster=file:///x]'))
  assert.deepEqual(segments.map(segment => [segment.type, segment.index]), [['text', 0], ['unknown', 1], ['text', 2], ['image', 3], ['video', 4]])
  assert.equal(segments[1].label, '消息段：unknown')
  assert.equal(segments[2].text, '[CQ:,bad]')
  assert.equal(segments[3].src, '')
  assert.equal(segments[3].canResolve, true)
  assert.equal(segments[4].src, '')
  assert.equal(segments[4].poster, '')
  assert.equal(segments[4].canResolve, false)
  assert.deepEqual(eventMessageSegments(event('[CQ:image,__proto__=safe,file_id=id]'))[0].data, { ['__proto__']: 'safe', file_id: 'id' })
  assert.equal(eventMessageSegments(event('[CQ:image,file_id=id]'))[0].canResolve, true)
})

test('Message field precedence and missing or malformed payloads are predictable', () => {
  const primary = [{ type: 'image', data: { url: 'https://example.test/primary' } }]
  assert.equal(eventPreviewSegments(event('fallback', { message_segments: primary, raw_message: '[CQ:video,file=other]' }))[0].src, 'https://example.test/primary')
  assert.equal(eventMessageSegments({ raw_message: 'raw only' })[0].text, 'raw only')
  assert.equal(eventMessageSegments(event(['literal [CQ:image,file=x]', false, {}, { type: 'text', data: { text: 5 } }]))[0].text, 'literal [CQ:image,file=x]')
  assert.deepEqual(eventMessageSegments(event(['one', false, {}, 'two'])).map(segment => segment.index), [0, 3])
  for (const value of [null, undefined, {}, { payload: null }, { message: false }, { message: {} }, { message: '' }]) {
    assert.deepEqual(eventMessageSegments(value), [])
    assert.deepEqual(eventPreviewSegments(value), [])
  }
})
