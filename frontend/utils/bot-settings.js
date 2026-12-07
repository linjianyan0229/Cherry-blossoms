export const BOT_SETTINGS_FIELDS = ['trigger_commands', 'user_whitelist', 'group_whitelist']

const unique = values => [...new Set(values.map(value => value.trim()).filter(Boolean))]

function validate(settings) {
  const errors = {}
  const commands = settings.trigger_commands
  if (commands.length > 32) errors.trigger_commands = '触发指令最多 32 条。'
  else if (commands.some(command => Array.from(command).length > 32)) errors.trigger_commands = '每条指令最多 32 个字。'
  else if (commands.some(command => /[\s\u0000-\u001f\u007f]/u.test(command) || /\[CQ:/iu.test(command))) {
    errors.trigger_commands = '指令不能包含空白、控制字符或 CQ 码。'
  }
  for (const key of ['user_whitelist', 'group_whitelist']) {
    if (settings[key].length > 500) errors[key] = '每个白名单最多 500 条。'
    else if (settings[key].some(value => !/^[1-9]\d{0,19}$/u.test(value))) {
      errors[key] = '请输入不带前导零的正整数，每个号码最多 20 位。'
    }
  }
  return errors
}

export function parseBotSettingsDraft(draft) {
  const settings = Object.fromEntries(BOT_SETTINGS_FIELDS.map(key => [
    key, unique((typeof draft?.[key] === 'string' ? draft[key] : '').split(/\r\n?|\n/u)),
  ]))
  settings.auto_reply_enabled = draft?.auto_reply_enabled === true
  const errors = validate(settings)
  return { settings, errors, valid: Object.keys(errors).length === 0 }
}

export function readBotSettings(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)
    || BOT_SETTINGS_FIELDS.some(key => !Array.isArray(settings[key]) || settings[key].some(value => typeof value !== 'string'))
    || (settings.auto_reply_enabled !== undefined && typeof settings.auto_reply_enabled !== 'boolean')) {
    throw new Error('服务器返回了无效设置，请重试。')
  }
  const normalized = Object.fromEntries(BOT_SETTINGS_FIELDS.map(key => [key, unique(settings[key])]))
  normalized.auto_reply_enabled = settings.auto_reply_enabled ?? false
  if (Object.keys(validate(normalized)).length) throw new Error('服务器返回了无效设置，请重试。')
  return normalized
}

export function botSettingsToDraft(settings) {
  const normalized = readBotSettings(settings)
  return Object.fromEntries(BOT_SETTINGS_FIELDS.map(key => [key, normalized[key].join('\n')]))
}
