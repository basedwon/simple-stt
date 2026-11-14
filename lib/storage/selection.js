// lib/storage/selection.js

// Store selection is custody selection, never an implicit migration/sync job.
function createStorageSelection(browser) {
  if (!browser) throw new Error('Browser repository is required')
  let host = null
  let selected = 'browser'
  return {
    get current() { return selected },
    get repository() { return selected === 'browser' ? browser : host },
    get choices() { return host ? ['browser', 'host'] : ['browser'] },
    attach (repository) {
      if (selected === 'host') {
        throw new Error('Select browser storage before changing host')
      }
      host = repository
    },
    select (choice, { decision } = {}) {
      if (!['browser', 'host'].includes(choice) ||
          (choice === 'host' && !host)) {
        throw new Error('Storage choice is unavailable')
      }
      if (choice !== selected && decision !== 'use-existing') {
        throw new Error('Explicit use-existing decision required')
      }
      selected = choice
      return this.repository
    },
    detach () {
      if (selected === 'host') {
        throw new Error('Select browser storage before disconnecting host')
      }
      host = null
    },
  }
}

export { createStorageSelection }
