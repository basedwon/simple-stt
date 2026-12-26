// lib/runtime/browser-storage.js

import { portableRepository } from '../storage/portable-repository.js'

function attachmentChanged() {
  return Object.assign(new Error('Host attachment changed before connection completed'),
    { code: 'host-changed', deliveryUncertain: false })
}

function selectionChanged() {
  return Object.assign(new Error(
    'Storage selection changed before loading completed',
  ), { code: 'storage-changed', deliveryUncertain: false })
}

function repositoryForChoice(choice, browser, host) {
  if (choice === 'browser') return browser
  if (choice === 'host' && host?.repository) return host.repository
  throw new Error('Storage choice is unavailable')
}

function selectedRepository(selection) {
  // Keep the captured store identity stable until the selected owner changes.
  // Saves and their completion status use that identity to fence stale writes.
  let source = null
  let adapter = null
  const current = () => {
    const selected = selection.repository
    if (selected !== source) {
      source = selected
      adapter = portableRepository(selected)
    }
    return adapter
  }
  return {
    identity: 'selected-browser-storage',
    capture: current,
    history: id => current().history?.(id) || null,
    load: (id, options) => current().load(id, options),
    save: (id, state) => current().save(id, state),
    list: (...args) => current().list?.(...args),
    remove: id => current().remove?.(id),
    export: id => current().export(id),
    import: (text, options) => current().import(text, options),
  }
}

export { attachmentChanged, selectionChanged, repositoryForChoice,
  selectedRepository }
