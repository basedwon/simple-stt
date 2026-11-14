// lib/storage/portable-repository.js

import { exportRecord, importRecord } from './portability.js'
import { createRecord, workspaceId } from './schema.js'

function portableRepository(repository) {
  const captures = new WeakMap()
  return {
    ...repository,
    // Capture the actual store before queuing saves during an explicit switch.
    ...(repository.capture ? {
      capture () {
        const active = repository.capture()
        if (!captures.has(active)) {
          captures.set(active, portableRepository(active))
        }
        return captures.get(active)
      },
    } : {}),
    async export(id = 'default') {
      if (repository.export) return repository.export(id)
      const state = await repository.load(id)
      if (!state) throw new Error('Workspace not found')
      return exportRecord(createRecord(id, state))
    },
    async import(text, { replace = false, id } = {}) {
      if (repository.import) return repository.import(text, { replace, id })
      const record = importRecord(text)
      const destination = workspaceId(id || record.id)
      if (record.history?.length) {
        throw new Error('Selected storage does not support retained history')
      }
      if (!replace && await repository.load(destination)) {
        throw new Error('Explicit replacement required for existing workspace')
      }
      await repository.save(destination, record.state)
      return createRecord(destination, record.state)
    },
  }
}

export { portableRepository }
