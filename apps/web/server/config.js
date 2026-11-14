// apps/web/server/config.js

const path = require('node:path')
const { projectConfig } = require('../../../config/project.cjs')
const ports = {
  development: 9980,
  stable: 9982,
  production: 9984,
}

function hostSettings(opts = {}) {
  const mode = validMode(opts.mode || 'development')
  const config = opts.config || (opts.dataRoot ? null : projectConfig(opts))
  const configured = config?.get(`simpleStt.host.${mode}`, {}) || {}
  const port = validPort(opts.port ?? configured.port ?? ports[mode])
  const host = opts.host || configured.host || 'localhost'
  const dataRoot = opts.dataRoot || configured.dataRoot || resolveDataRoot(
    config,
    mode,
  )
  const projectRoot = path.resolve(opts.projectRoot || path.join(
    __dirname,
    '../../..',
  ))

  if (!isLoopbackHost(host))
    throw new Error('Simple STT host must listen on a loopback address')

  return {
    dataRoot: path.resolve(dataRoot),
    host,
    mode,
    port,
    projectRoot,
  }
}

function resolveDataRoot(config, mode) {
  return config.resolve(`@@data/simple-stt/${mode}`)
}

function validMode(value) {
  if (!Object.hasOwn(ports, value))
    throw new Error('Mode must be development, stable, or production')
  return value
}

function validPort(value) {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Port must be an integer from 0 to 65535')
  return port
}

function isLoopbackHost(value) {
  return ['127.0.0.1', '::1', 'localhost'].includes(value)
}

module.exports = {
  hostSettings,
  isLoopbackHost,
  ports,
  validMode,
  validPort,
}
