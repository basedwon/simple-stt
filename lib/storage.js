// lib/storage.js

export { createMemoryRepository } from '../adapters/storage/memory.js'
export { createRepository } from './storage/repository.js'
export { portableRepository } from './storage/portable-repository.js'
export { importRecord, exportRecord } from './storage/portability.js'
export { createRecord, validateRecord, SCHEMA_VERSION } from './storage/schema.js'
