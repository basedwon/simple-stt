// lib/speech/registry.js

import { validateProvider } from './provider.js'

function createRegistry(providers = []) {
  const entries = new Map()
  const registry = {
    register (provider) {
      validateProvider(provider)
      if (entries.has(provider.id)) {
        throw new Error(`Provider already registered: ${provider.id}`)
      }
      entries.set(provider.id, provider)
      return registry
    },
    get (id) {
      const provider = entries.get(id)
      if (!provider) throw new Error(`Unknown provider: ${id}`)
      return provider
    },
    list () {
      return [...entries.values()].map(provider => structuredClone(
        Object.fromEntries(['id', 'label', 'capabilities', 'simulation',
          'timeouts', 'privacy'].filter(key => provider[key] !== undefined)
          .map(key => [key, provider[key]])),
      ))
    },
  }
  providers.forEach(provider => registry.register(provider))
  return registry
}

export { createRegistry }
