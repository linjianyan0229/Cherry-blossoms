const assert = require('node:assert/strict');
const test = require('node:test');
const { createMediaRateLimiter, eventMediaSegment, resolveEventMedia, safeMediaUrl } = require('../src/event-media');

function event(message, extra = {}) {
  return { id: 'stored-event', payload: { self_id: 10001, post_type: 'message', message, ...extra } };
}

const ok = data => ({ status: 'ok', retcode: 0, data });
const noAction = () => assert.fail('A direct URL must not invoke a gateway action.');

test('Media URLs accept absolute HTTP(S) without userinfo, controls or backslashes', () => {
  assert.equal(safeMediaUrl(' https://cdn.example/image?signature=a%2Bb%3D '), 'https://cdn.example/image?signature=a%2Bb%3D');
  assert.equal(safeMediaUrl('http://cdn.example/video.mp4'), 'http://cdn.example/video.mp4');
  for (const value of [undefined, {}, 'javascript:alert(1)', 'data:image/png;base64,abc', 'file:///tmp/image.png',
    '//cdn.example/image.png', '/tmp/image.png', 'https://user:secret@cdn.example/image', 'https://@cdn.example/image',
    'https://cdn.example\\@other.example/image', 'https://cdn.example/image\n', 'https:///missing-authority']) {
    assert.equal(safeMediaUrl(value), '', String(value));
  }
});

test('Array media indexing preserves invalid elements and message_segments takes precedence', () => {
  const image = { type: 'image', data: { file: 'image-file' } };
  const item = event('fallback[CQ:video,file=wrong]', {
    message_segments: [null, 'array [CQ:image,file=literal] text', { type: 'text', data: { text: 'hello' } }, image],
  });
  assert.deepEqual(eventMediaSegment(item, 3), image);
  for (const index of [0, 1, 2, 4, -1, 0.5, NaN, '3', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => eventMediaSegment(item, index), { statusCode: 400 });
  }
});

test('CQ text, unknown types and malformed CQ retain the frontend original indices', () => {
  const item = event('prefix[CQ:unknown,foo=bar][CQ:image,file=image-id,url=https://cdn.example/a?x=a=b&#44;c&amp;y=2]tail[CQ:bad type,file=no][CQ:video,file=video-id]');
  assert.deepEqual(eventMediaSegment(item, 2), {
    type: 'image', data: { file: 'image-id', url: 'https://cdn.example/a?x=a=b,c&y=2' },
  });
  assert.deepEqual(eventMediaSegment(item, 4), { type: 'video', data: { file: 'video-id' } });
  for (const index of [0, 1, 3]) assert.throws(() => eventMediaSegment(item, index), { statusCode: 400 });
  const raw = event(undefined, { post_type: 'message_sent', raw_message: '[CQ:image,file=&amp;#91;literal&#93;]' });
  assert.equal(eventMediaSegment(raw, 0).data.file, '&#91;literal]');
  assert.equal(eventMediaSegment(event([{ type: 'image', data: { file: '&amp;#91;literal' } }]), 0).data.file, '&amp;#91;literal');
});

test('Direct media URLs work without an API connection and return only the public media fields', async () => {
  const item = event([{ type: 'video', data: {
    file: 'https://cdn.example/video.mp4', thumbnail: 'https://cdn.example/poster.png',
    file_name: '../clip.mp4', ignored: 'private metadata',
  } }], { post_type: 'message_sent' });
  assert.deepEqual(await resolveEventMedia(item, 0, noAction), {
    type: 'video', url: 'https://cdn.example/video.mp4', poster: 'https://cdn.example/poster.png', file_name: 'clip.mp4',
  });
  assert.deepEqual(await resolveEventMedia(event([{ type: 'image', data: { src: 'https://cdn.example/fallback.png' } }]), 0, noAction), {
    type: 'image', url: 'https://cdn.example/fallback.png',
  });
});

test('Image file IDs use get_image and refresh an existing event URL', async () => {
  const item = event([{ type: 'image', data: { file: 'stored-image-id.image', url: 'https://cdn.example/stale' } }]);
  const calls = [];
  const media = await resolveEventMedia(item, 0, async (action, params) => {
    calls.push({ action, params });
    return ok({ url: 'https://cdn.example/fresh?signature=fixture', file: '/napcat/private/image.png', file_name: 'image.png', base64: 'private base64' });
  });
  assert.deepEqual(calls, [{ action: 'get_image', params: { file: 'stored-image-id.image' } }]);
  assert.deepEqual(media, { type: 'image', url: 'https://cdn.example/fresh?signature=fixture', file_name: 'image.png' });
  assert.equal(JSON.stringify(media).includes('/napcat'), false);
  assert.equal(JSON.stringify(media).includes('base64'), false);
});

test('Video IDs use get_file, prefer file_id and retain a safe event poster', async () => {
  const item = event('[CQ:video,file=https://cdn.example/stale.mp4,file_id=base64/a+b=,thumb=https://cdn.example/poster.png]');
  const media = await resolveEventMedia(item, 0, async (action, params) => {
    assert.equal(action, 'get_file');
    assert.deepEqual(params, { file: 'base64/a+b=' });
    return ok({ url: '', file: 'https://cdn.example/fresh.mp4', file_name: 'C:\\private\\clip.mp4' });
  });
  assert.deepEqual(media, { type: 'video', url: 'https://cdn.example/fresh.mp4', poster: 'https://cdn.example/poster.png', file_name: 'clip.mp4' });
});

test('URL/local-path media references never become gateway file lookup parameters', async () => {
  for (const file of ['http://internal.example/private', 'https://internal.example/private', 'file:///etc/passwd',
    'data:image/png;base64,abc', '/app/private.png', 'C:\\private.png', '../private.png', 'folder/../private.png', '\\server\\private', 'id\u0000secret']) {
    const item = event([{ type: 'image', data: { file } }]);
    if (/^https?:/.test(file)) {
      assert.equal((await resolveEventMedia(item, 0, noAction)).url, file);
    } else {
      await assert.rejects(resolveEventMedia(item, 0, noAction), { statusCode: 502 });
    }
  }
});

test('Unsafe upstream URLs, local files and base64 cannot reach browser media src', async () => {
  const item = event([{ type: 'image', data: { file: 'opaque-id', url: 'https://cdn.example/stale' } }]);
  for (const data of [
    { file: '/napcat/download/private.png', base64: 'private-base64' },
    { url: 'file:///napcat/private.png' }, { url: 'javascript:alert(1)' },
    { url: 'https://admin:secret@cdn.example/private' }, { url: 'data:image/png;base64,private' },
  ]) {
    await assert.rejects(resolveEventMedia(item, 0, async () => ok(data)), error => {
      assert.equal(error.statusCode, 502);
      assert.equal(/private|napcat|secret|base64|javascript/.test(error.message), false);
      return true;
    });
  }
});

test('Gateway failures produce stable safe disconnected, timeout and upstream errors', async () => {
  const item = event([{ type: 'video', data: { file: 'opaque-id' } }]);
  for (const statusCode of [503, 504, 502, 400, undefined]) {
    await assert.rejects(resolveEventMedia(item, 0, async () => {
      throw Object.assign(new Error('private signed URL /napcat/file secret'), { statusCode });
    }), error => {
      assert.equal(error.statusCode, statusCode === 503 || statusCode === 504 ? statusCode : 502);
      assert.equal(/private|secret|napcat/.test(error.message), false);
      return true;
    });
  }
  for (const result of [null, {}, { status: 'failed', retcode: 100, message: 'private data' }, { status: 'ok', retcode: 1, data: {} }]) {
    await assert.rejects(resolveEventMedia(item, 0, async () => result), { statusCode: 502 });
  }
});

test('Media request rate limits are independent per IP and expire on a sliding minute', () => {
  let current = 1000;
  const allowed = createMediaRateLimiter({ now: () => current });
  for (let index = 0; index < 60; index += 1) assert.equal(allowed('first'), true);
  assert.equal(allowed('first'), false);
  assert.equal(allowed('second'), true);
  current += 59_999;
  assert.equal(allowed('first'), false);
  current += 1;
  assert.equal(allowed('first'), true);
  assert.equal(allowed('second'), true);
});
