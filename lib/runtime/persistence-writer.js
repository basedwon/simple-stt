// lib/runtime/persistence-writer.js

import { cloneState, freezeSnapshot, snapshotWriter } from '../storage/schema.js'

// The repository write is one operation; the caller owns admission and queue.
function createPersistenceWriter(options) {
  const {
    getReady, replacements, getLoadBlocked, pendingHistory,
    workspaceId, capturedRepository, publishSave,
  } = options

  async function writeSave(job, required = false) {
    const activeRepository = job.repository
    await getReady()
    if (job.replacement !== (replacements.get(activeRepository) || 0)) {
      return false
    }
    try {
      if (getLoadBlocked()) throw new Error(getLoadBlocked())
      const writer = activeRepository[snapshotWriter]
      const trusted = writer?.save === activeRepository.save &&
        typeof writer?.write === 'function'
      const state = trusted ? job.state : cloneState(job.state)
      const retained = job.retained
      const history = activeRepository.history?.(workspaceId)
      const commitsHistory = activeRepository.commitHistory &&
        (!writer || writer.save === activeRepository.save)
      if (history && !commitsHistory) {
        for (const item of retained) await history.put(item)
      }
      const options = {
        ...job.cursor,
        action: job.action, checkpoint: job.checkpoint,
        ...(commitsHistory ? { retained } : {}),
      }
      const receipt = trusted
        ? await writer.write(workspaceId, state, options)
        : await activeRepository.save(workspaceId, state, options)
      if (job.cursor?.expectedRevision !== undefined && receipt?.revision)
        job.cursor.expectedRevision = receipt.revision
      const historyIds = []
      const originals = pendingHistory.get(activeRepository)
      // A retired store may finish a valid write, but its acknowledgement
      // belongs to that store. Keep it for when the user selects it again.
      const currentOwner = activeRepository === capturedRepository()
      if (currentOwner) {
        for (const item of retained) {
          if (originals?.get(item.id) !== item) continue
          originals.delete(item.id)
          historyIds.push(item.id)
        }
        if (originals?.size === 0) pendingHistory.delete(activeRepository)
      }
      publishSave(activeRepository, 'saved', '', { historyIds })
      return true
    } catch (err) {
      if (job.cursor?.expectedRevision !== undefined &&
          err?.committedRevision === job.cursor.expectedRevision + 1)
        job.cursor.expectedRevision = err.committedRevision
      if (required) throw err
      publishSave(activeRepository, 'error', err?.message || 'Save failed',
        { errorCode: err?.code || '' })
      return false
    }
  }

  return writeSave
}

function persistedState(source) {
  const state = {
    ...source,
    editPending: false, transferring: false, composing: false,
    disposed: false,
  }
  delete state.session
  delete state.persistence
  return freezeSnapshot(state)
}


export { createPersistenceWriter, persistedState }
