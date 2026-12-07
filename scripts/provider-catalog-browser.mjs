// Keep complete upstream records in the canonical catalog; ship the fields used
// by the settings editor without repeating upstream exports and source IDs.
const browserFields = [
  'id', 'name', 'base_url', 'protocol', 'auth_type', 'headers', 'plan', 'region',
  'models_url', 'query_params', 'endpoint_is_full_url', 'protocol_detail',
  'website_url', 'category', 'template_values', 'model_ids', 'endpoint_candidates',
  'limitations',
]

export function browserProviderCatalog(catalog) {
  return {
    version: catalog.version,
    entries: catalog.entries.map(entry => ({
      ...Object.fromEntries(browserFields.map(field => [field, entry[field]])),
      sources: [...new Set(entry.sources.map(source => source.file))].map(file => ({ file })),
    })),
  }
}

export function providerCatalogBrowserPlugin() {
  return {
    name: 'provider-catalog-browser',
    enforce: 'pre',
    transform(source, id) {
      if (!id.split('?')[0].replace(/\\/g, '/').endsWith('/shared/provider-catalog.json')) return null
      return { code: JSON.stringify(browserProviderCatalog(JSON.parse(source))), map: null }
    },
  }
}
