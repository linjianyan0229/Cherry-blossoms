import { formatTime, logCategoryLabel, logLevelLabel } from './display.js'

// Keep control sequences visible as text; the viewer never interprets ANSI or HTML.
export function terminalText(value) {
  const text = typeof value === 'string' ? value : value == null ? '' : String(value)
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

function detailsText(value) {
  if (value == null || (typeof value === 'object' && Object.keys(value).length === 0)) return ''
  if (typeof value === 'string') return terminalText(value)
  const seen = new WeakSet()
  try {
    return terminalText(JSON.stringify(value, (_key, entry) => {
      if (typeof entry === 'bigint') return String(entry)
      if (entry && typeof entry === 'object') {
        if (seen.has(entry)) return '[循环引用]'
        seen.add(entry)
      }
      return entry
    }, 2))
  } catch {
    return '[详情无法序列化]'
  }
}

function timestamp(value) {
  if (value == null || value === '' || typeof value === 'boolean') return NaN
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()))) {
    const numeric = Number(value)
    return Math.abs(numeric) < 1e11 ? numeric * 1000 : numeric
  }
  return value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN
}

export function terminalRows(items) {
  if (!Array.isArray(items)) return []
  return items.filter(item => item && typeof item === 'object' && !Array.isArray(item)).map((item, index) => {
    const at = timestamp(item.at)
    const valid = Number.isFinite(at) && Number.isFinite(new Date(at).getTime())
    const level = terminalText(item.level || 'info')
    const category = terminalText(item.category || 'system')
    const message = terminalText(item.message) || '运行记录'
    const details = detailsText(item.details)
    const levelLabel = logLevelLabel(level)
    const categoryLabel = logCategoryLabel(category)
    return {
      key: item.id == null ? `log-${index}` : String(item.id),
      item, index, at: valid ? at : 0,
      datetime: valid ? new Date(at).toISOString() : undefined,
      time: valid ? formatTime(new Date(at), true) : '时间未知',
      level, category, levelLabel, categoryLabel, message, details,
      tone: ['error', 'success', 'debug'].includes(level) ? level : ['warn', 'warning'].includes(level) ? 'warning' : 'info',
      search: [message, details, level, category, levelLabel, categoryLabel].join('\n').toLowerCase(),
    }
  }).sort((left, right) => left.at - right.at || right.index - left.index)
}

export function filterTerminalRows(rows, { query = '', level = 'all', category = 'all' } = {}) {
  const keyword = query.trim().toLowerCase()
  return rows.filter(row => (level === 'all' || row.level === level)
    && (category === 'all' || row.category === category)
    && (!keyword || row.search.includes(keyword)))
}

export function terminalCopyText(rows) {
  return rows.map(row => `[${row.time}] [${row.level.toUpperCase()} / ${row.levelLabel}] [${row.categoryLabel}] ${row.message}${row.details ? `\n${row.details}` : ''}`).join('\n\n')
}

export function terminalIsAtBottom(element, threshold = 24) {
  return !element || element.scrollHeight - element.clientHeight - element.scrollTop <= threshold
}

export function scrollTerminalToBottom(element) {
  if (element) element.scrollTop = element.scrollHeight
}
