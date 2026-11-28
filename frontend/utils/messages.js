import { eventActor, eventText, formatTime } from './display.js'
import { eventPreviewSegments } from './event-media.js'

function idText(value) {
  if (typeof value === 'string') return value.trim()
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

function timestamp(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null
  const numeric = typeof value === 'number' || (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()))
  const milliseconds = numeric ? Number(value) * (Math.abs(Number(value)) < 1e11 ? 1000 : 1) : Date.parse(value)
  return Number.isFinite(milliseconds) && Number.isFinite(new Date(milliseconds).getTime()) ? milliseconds : null
}

export function getReceivedMessages(items = [], selfId) {
  const accountId = idText(selfId)
  if (!accountId || !Array.isArray(items)) return []
  return items.flatMap((item, index) => {
    const payload = item?.payload
    if (!['reverse-ws', 'http-post'].includes(item?.source)
      || !payload || typeof payload !== 'object' || Array.isArray(payload)
      || payload.post_type !== 'message'
      || !['group', 'private'].includes(payload.message_type)
      || idText(payload.self_id) !== accountId) return []
    const at = timestamp(item.received_at) ?? timestamp(payload.time)
    const content = eventText(payload.message_segments ?? payload.message ?? payload.raw_message)
    return [{
      item,
      key: item.id ?? `${item.source}:${payload.message_type}:${payload.message_id ?? index}:${at ?? ''}`,
      index,
      at,
      kind: payload.message_type,
      kindLabel: payload.message_type === 'group' ? '群聊' : '私聊',
      groupId: idText(payload.group_id),
      sender: eventActor(item),
      senderId: idText(payload.user_id) || idText(payload.sender?.user_id),
      datetime: at === null ? undefined : new Date(at).toISOString(),
      time: at === null ? '时间未知' : formatTime(at, true),
      text: content.trim() ? content : '[空消息]',
      previews: eventPreviewSegments(item),
    }]
  }).sort((left, right) => (left.at ?? 0) - (right.at ?? 0) || right.index - left.index)
}

export function scrollMessageFeedToBottom(element) {
  if (element) element.scrollTop = element.scrollHeight
}
