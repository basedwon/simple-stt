// packages/daemon/service.cjs

const { createServiceHost } = require('./core/host.cjs')
const {
  resolveServiceSettings, loadServiceConfig, DEFAULT_PORT,
} = require('./config/settings.cjs')
const {
  SERVICE_NAME, PROTOCOL_VERSION,
} = require('./core/protocol.cjs')

module.exports = {
  createServiceHost,
  resolveServiceSettings,
  loadServiceConfig,
  DEFAULT_PORT,
  SERVICE_NAME,
  PROTOCOL_VERSION,
}
