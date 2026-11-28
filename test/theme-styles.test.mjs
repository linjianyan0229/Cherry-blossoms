import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse as parseVue } from '@vue/compiler-sfc'
import postcss from 'postcss'

const frontendRoot = fileURLToPath(new URL('../frontend/', import.meta.url))
const themeFile = path.join(frontendRoot, 'themes.css')
const colorNames = new Set(`aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato transparent turquoise violet wheat white whitesmoke yellow yellowgreen`.split(' '))
const requiredTokens = `bg surface surface-raised surface-muted surface-hover surface-active border border-strong border-subtle text text-secondary text-muted text-faint accent accent-hover accent-soft accent-border on-accent success success-soft warning warning-soft danger danger-soft info info-soft focus shadow overlay media-bg media-label-bg media-label-text terminal-bg terminal-text terminal-muted terminal-details terminal-border terminal-control terminal-control-hover terminal-info terminal-success terminal-warning terminal-danger terminal-debug`.split(' ').map(name => `--color-${name}`)

async function findStyles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = await Promise.all(entries.map(entry => {
    const filename = path.join(directory, entry.name)
    return entry.isDirectory() ? findStyles(filename) : /\.(?:css|vue)$/.test(entry.name) ? [filename] : []
  }))
  return files.flat().sort()
}

function staticInlineStyles(node, styles = []) {
  for (const attribute of node?.props || []) {
    // Vue expression bindings remain JavaScript: avatar dimensions and business
    // strings must not be interpreted as CSS declarations.
    if (attribute.type === 6 && attribute.name === 'style' && attribute.value?.content) {
      styles.push(attribute.value.content)
    }
  }
  for (const child of node?.children || []) staticInlineStyles(child, styles)
  return styles
}

function parseStyles(filename, source) {
  if (filename.endsWith('.css')) return [postcss.parse(source, { from: filename })]
  const { descriptor, errors } = parseVue(source, { filename })
  assert.deepEqual(errors, [], `Cannot parse ${path.relative(frontendRoot, filename)}`)
  const blocks = descriptor.styles.map(style => style.content)
  blocks.push(...staticInlineStyles(descriptor.template?.ast).map(style => `.__inline_style__ { ${style} }`))
  return blocks.map(style => postcss.parse(style, { from: filename }))
}

function rawColors(value) {
  // Quoted content and URLs are data rather than CSS color values. Parsing
  // declarations separately also avoids mistaking ID selectors for hex colors.
  const cssValue = value.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\(\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^)])*\s*\)/gi, '')
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '')
  const found = []
  for (const match of cssValue.matchAll(/#[\da-f]{3,8}\b/gi)) found.push(match[0])
  for (const match of cssValue.matchAll(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\s*\(/gi)) found.push(match[0])
  for (const word of cssValue.match(/--[\w-]+|[a-z][\w-]*/gi) || []) {
    if (colorNames.has(word.toLowerCase())) found.push(word)
  }
  return found
}

const styleFiles = await findStyles(frontendRoot)
const allStyles = await Promise.all(styleFiles.map(async filename => ({
  filename,
  roots: parseStyles(filename, await readFile(filename, 'utf8')),
})))

function paletteFrom(themes, selectorPattern) {
  const values = new Map()
  themes.walkRules(rule => {
    if (!rule.selectors.some(selector => selectorPattern.test(selector.trim()))) return
    rule.each(node => {
      if (node.type === 'decl' && (node.prop.startsWith('--color-') || node.prop === 'color-scheme')) {
        values.set(node.prop, node.value)
      }
    })
  })
  return values
}

function backgroundLuminance(palette, property, seen = new Set()) {
  assert.ok(!seen.has(property), `Circular theme color: ${property}`)
  seen.add(property)
  const value = palette.get(property)?.trim()
  const reference = value?.match(/^var\((--color-[\w-]+)\)$/)
  if (reference) return backgroundLuminance(palette, reference[1], seen)
  const hex = value?.match(/^#([\da-f]{3}|[\da-f]{6})$/i)
  assert.ok(hex, `${property} must resolve to an opaque palette background`)
  const digits = hex[1].length === 3 ? [...hex[1]].map(char => char + char).join('') : hex[1]
  const channels = [0, 2, 4].map(index => parseInt(digits.slice(index, index + 2), 16) / 255)
    .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722
}

test('The theme guard recognizes raw colors without confusing selectors, URLs, content or avatar dimensions', () => {
  assert.deepEqual(rawColors('1px solid #fff'), ['#fff'])
  assert.deepEqual(rawColors('linear-gradient(black, rgba(1, 2, 3, .5), hsl(0 0% 90%))'), ['rgba(', 'hsl(', 'black'])
  assert.deepEqual(rawColors('white transparent'), ['white', 'transparent'])
  assert.deepEqual(rawColors('var(--color-white) var(--purple) var(--green) currentColor inherit'), [])
  assert.deepEqual(rawColors('url("/images/white#abc.png") "black"'), [])
  const fixture = parseStyles('avatar.vue', '<template><span id="fff" :style="{ \'--event-avatar-size\': `${size}px` }" style="color: var(--color-text)" /></template><style>#abc { width: 44px; color: var(--color-text); }</style>')
  const violations = []
  fixture.forEach(root => root.walkDecls(declaration => violations.push(...rawColors(declaration.value))))
  assert.deepEqual(violations, [])
})

test('Every frontend CSS and Vue style uses theme tokens instead of independent color values', () => {
  const violations = []
  for (const { filename, roots } of allStyles) {
    if (filename === themeFile) continue
    for (const root of roots) root.walkDecls(declaration => {
      if (rawColors(declaration.value).length) violations.push(`${path.relative(frontendRoot, filename)}:${declaration.source?.start?.line || 0} ${declaration.prop}`)
    })
  }
  assert.deepEqual(violations, [], 'Move color literals into frontend/themes.css and reference a semantic token')
})

test('Every referenced semantic color token is defined by the global theme', async () => {
  const theme = postcss.parse(await readFile(themeFile, 'utf8'), { from: themeFile })
  const defined = new Set()
  theme.walkDecls(declaration => {
    if (declaration.prop.startsWith('--color-')) defined.add(declaration.prop)
  })
  const missing = new Set()
  for (const { roots } of allStyles) for (const root of roots) root.walkDecls(declaration => {
    for (const match of declaration.value.matchAll(/var\(\s*(--color-[\w-]+)/g)) {
      if (!defined.has(match[1])) missing.add(match[1])
    }
  })
  assert.deepEqual([...missing].sort(), [], 'Define all semantic color tokens in frontend/themes.css')
})

test('Light and dark palettes fully cover the contract and each other with theme-aware native controls and terminals', async () => {
  const theme = postcss.parse(await readFile(themeFile, 'utf8'), { from: themeFile })
  const light = paletteFrom(theme, /^:root(?:\[data-theme=(?:"light"|'light'|light)\])?$/)
  const dark = paletteFrom(theme, /^(?::root|html)\[data-theme=(?:"dark"|'dark'|dark)\]$/)
  for (const [name, palette] of [['light', light], ['dark', dark]]) {
    for (const token of requiredTokens) assert.ok(palette.get(token), `${name} palette is missing ${token}`)
    assert.equal(palette.get('color-scheme'), name)
  }
  assert.deepEqual([...light.keys()].sort(), [...dark.keys()].sort(), 'Both palettes must explicitly cover every semantic token')
  assert.notEqual(light.get('--color-bg'), dark.get('--color-bg'))
  assert.notEqual(light.get('--color-text'), dark.get('--color-text'))
  assert.ok(backgroundLuminance(light, '--color-terminal-bg') > .6, 'The light terminal must use a light background')
  assert.ok(backgroundLuminance(dark, '--color-terminal-bg') < .2, 'The dark terminal must use a dark background')
})

test('Components inherit the document color scheme and never invert real media to emulate themes', () => {
  const violations = []
  for (const { filename, roots } of allStyles) {
    if (filename === themeFile) continue
    for (const root of roots) root.walkDecls(declaration => {
      if (declaration.prop === 'color-scheme' && declaration.value.trim() !== 'inherit') {
        violations.push(`${path.relative(frontendRoot, filename)} fixes color-scheme`)
      }
      if (/^(?:-webkit-)?filter$/.test(declaration.prop) && /\binvert\s*\(/i.test(declaration.value)) {
        violations.push(`${path.relative(frontendRoot, filename)} inverts media`)
      }
    })
  }
  assert.deepEqual(violations, [])
})
