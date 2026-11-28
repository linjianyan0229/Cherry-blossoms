import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import test from 'node:test'

async function findFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map(entry => {
    const filename = path.join(directory, entry.name)
    if (entry.isDirectory()) return findFiles(filename)
    return /\.(vue|css)$/.test(entry.name) ? [[filename]] : [[]]
  }))
  return nested.flat(2)
}

const frontend = fileURLToPath(new URL('../frontend', import.meta.url))
const filenames = await findFiles(frontend)
const sources = await Promise.all(filenames.map(async filename => [filename, await readFile(filename, 'utf8')]))
const component = sources.find(([filename]) => filename.endsWith(path.join('components', 'AppSelect.vue')))
const stylesheet = sources.find(([filename]) => filename.endsWith('dropdowns.css'))

test('Business UI uses one shared selection component', () => {
  assert.ok(component)
  assert.ok(stylesheet)
  const violations = []
  for (const [filename, source] of sources) {
    if (filename === component[0]) continue
    if (/<\s*(select|el-select|el-option)\b/i.test(source)) violations.push(path.relative(frontend, filename))
  }
  assert.deepEqual(violations, [])
})

test('Shared selection exposes the global dropdown contract', () => {
  const vue = component[1]
  const css = stylesheet[1]
  for (const text of ['modelValue:', 'options:', 'ariaLabel:', '<el-option', ':model-value=', ':disabled=', ':filterable=', ':teleported="true"', ':popper-class=', ':empty-values="[null, undefined]"', 'element-plus/es/components/select/style/css']) assert.ok(vue.includes(text), text)
  for (const text of ['--dropdown-control-height', '--dropdown-radius', '--dropdown-menu-radius', '--dropdown-font-size', 'var(--color-surface-raised)', 'max-width: calc(100vw - 24px)', 'max-height:', 'is-disabled', 'is-selected', 'focus-visible']) assert.ok(css.includes(text), text)
})
