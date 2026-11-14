// packages/daemon/core/workspace-api.cjs

function transportProjection(value) {
  if (!value || !Array.isArray(value.chunks)) return value
  return { ...value, chunks: value.chunks.map(chunk => ({
    ...chunk, vector: chunk.vector instanceof Float32Array
      ? Array.from(chunk.vector) : chunk.vector,
  })) }
}

async function workspaceOperation(repository, id, body) {
  const args = body.args
  if (!Array.isArray(args) || args.length > 3)
    throw new Error('Invalid workspace operation arguments')
  const history = () => repository.history(id)
  switch (body.action) {
    case 'loadRecord': return repository.loadRecord(id)
    case 'save': return repository.save(id, args[0], args[1])
    case 'export': return repository.export(id)
    case 'import': return repository.import(args[0], {
      id, replace: args[1]?.replace === true,
    })
    case 'remove': return repository.remove(id)
    case 'reset': return repository.reset({ confirmed: args[0]?.confirmed })
    case 'history.get': return history().get(args[0])
    case 'history.put': return history().put(args[0], args[1])
    case 'history.update': return history().update(...args)
    case 'history.remove': return history().remove(args[0])
    case 'history.list': return history().list(args[0])
    case 'history.exportAll': return history().exportAll()
    case 'history.settings.get': return history().settings.get()
    case 'history.settings.put': return history().settings.put(args[0])
    case 'history.projection.get':
      return transportProjection(await history().projection.get(args[0]))
    case 'history.projection.put': return history().projection.put(...args)
    case 'history.projection.clear': return history().projection.clear()
    case 'history.scan': {
      const offset = args[1]
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw new Error('Invalid history scan offset')
      const items = []
      let index = 0, bytes = 0
      for await (const item of history().scan(args[0] || {})) {
        if (index++ < offset) continue
        const size = Buffer.byteLength(JSON.stringify(item))
        if (items.length && (items.length >= 64 ||
            bytes + size > 1024 * 1024))
          return { items, next: offset + items.length }
        items.push(item)
        bytes += size
      }
      return { items, next: null }
    }
    default: throw new Error('Unknown workspace operation')
  }
}

module.exports = { workspaceOperation }
