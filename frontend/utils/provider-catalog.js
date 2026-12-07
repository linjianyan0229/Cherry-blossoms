// Load the full reference catalog only when provider settings are opened.
export async function loadProviderCatalog() {
  const { default: catalog } = await import('../../shared/provider-catalog.json', { with: { type: 'json' } })
  return catalog
}
