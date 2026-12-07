import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { browserProviderCatalog, providerCatalogBrowserPlugin } from '../scripts/provider-catalog-browser.mjs'

const source = await readFile(new URL('../shared/provider-catalog.json', import.meta.url), 'utf8')
const catalog = JSON.parse(source)

test('The browser catalog retains every editor field and source file without changing canonical records', () => {
  const browser = browserProviderCatalog(catalog)
  assert.equal(browser.entries.length, catalog.entries.length)
  browser.entries.forEach((entry, index) => {
    const canonical = catalog.entries[index]
    for (const [field, value] of Object.entries(entry)) {
      if (field !== 'sources') assert.deepEqual(value, canonical[field], `${canonical.id}: ${field}`)
    }
    assert.deepEqual(entry.sources.map(source => source.file), [...new Set(canonical.sources.map(source => source.file))])
  })
  assert.ok(Buffer.byteLength(JSON.stringify(browser)) < Buffer.byteLength(JSON.stringify(catalog)) * .6)
  assert.equal(JSON.stringify(catalog), JSON.stringify(JSON.parse(source)), 'The full source catalog must remain unchanged.')
})

test('Catalog compaction only transforms the canonical browser JSON import on Windows and POSIX', () => {
  const plugin = providerCatalogBrowserPlugin()
  const expected = browserProviderCatalog(catalog)
  for (const id of ['/repo/shared/provider-catalog.json', 'G:\\repo\\shared\\provider-catalog.json']) {
    assert.deepEqual(JSON.parse(plugin.transform(source, id).code), expected)
  }
  assert.equal(plugin.transform('export default {}', '/repo/frontend/components/BotSettings.vue'), null)
  assert.equal(plugin.transform('{}', '/repo/shared/unrelated.json'), null)
})
