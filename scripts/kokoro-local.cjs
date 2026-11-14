// scripts/kokoro-local.cjs

const { spawn, execFileSync } = require('node:child_process')
const { createInterface } = require('node:readline')
const { createServer } = require('node:http')
const path = require('node:path')
const { parseArgs } = require('node:util')
const { openSync, readSync, closeSync } = require('node:fs')
const { checkedOrigins } = require('../packages/daemon/core/protocol.cjs')

const voiceIds = ['af_heart', 'af_bella', 'am_adam', 'bf_emma']
const isWsl = () => process.platform === 'linux' &&
  Boolean(process.env.WSL_DISTRO_NAME)

function launchWorker(root, backend) {
  const script = path.join(__dirname, 'kokoro-native-worker.cjs')
  let command = process.execPath
  let args = [script, root, backend]
  if (backend === 'gpu' && isWsl()) {
    const win = file => execFileSync('wslpath', ['-w', file],
      { encoding: 'utf8' }).trim()
    command = 'node.exe'
    args = [win(script), win(root), backend]
  } else if (backend === 'gpu' && process.platform !== 'win32') {
    throw new Error('DirectML requires Windows or WSL interop')
  }
  const child = spawn(command, args, { windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'] })
  let pending, sequence = 0, ended = false, ready, rejectReady
  const startup = new Promise((resolve, reject) => {
    ready = resolve
    rejectReady = reject
  })
  const fail = () => {
    ended = true
    rejectReady(new Error('Native Kokoro worker unavailable'))
    pending?.reject(new Error('Native Kokoro worker unavailable'))
    pending = null
  }
  child.on('error', fail)
  child.on('close', fail)
  child.stdin.on('error', fail)
  child.stderr.resume()
  createInterface({ input: child.stdout }).on('line', line => {
    let reply
    try { reply = JSON.parse(line) } catch { return }
    if (reply.ready === true && reply.backend === backend) ready()
    else if (pending && reply.id === pending.id) {
      const task = pending
      pending = null
      if (typeof reply.wav === 'string' && reply.wav.length < 50000000)
        task.resolve(Buffer.from(reply.wav, 'base64'))
      else task.reject(new Error('Native Kokoro synthesis failed'))
    }
  })
  const close = () => {
    child.stdin.end()
    if (!ended) {
      const timer = setTimeout(() => child.kill(), 1500)
      timer.unref()
      child.once('close', () => clearTimeout(timer))
    }
  }
  return {
    backend, child, close,
    async start() {
      let timer
      try {
        await Promise.race([startup, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Kokoro startup timed out')),
            25000)
        })])
        return this
      } catch (error) { close(); throw error }
      finally { clearTimeout(timer) }
    },
    synthesize(task) {
      if (ended || pending) return Promise.reject(
        new Error('Kokoro unavailable or busy'))
      return new Promise((resolve, reject) => {
        pending = { id: ++sequence, resolve, reject }
        child.stdin.write(JSON.stringify({ ...task, id: sequence }) + '\n')
      })
    },
  }
}

function backendCandidates(mode, gpu) {
  // CPU is the higher-fidelity native backend for this quantized model.
  return mode === 'auto' ? (gpu ? ['cpu', 'gpu'] : ['cpu']) : [mode]
}

async function createWorker(root, mode) {
  const candidates = backendCandidates(mode, process.platform === 'win32' || isWsl())
  for (const backend of candidates) {
    try { return await launchWorker(root, backend).start() }
    catch (error) {
      if (backend === candidates[candidates.length - 1]) throw error
      console.log('Kokoro CPU unavailable; trying DirectML GPU')
    }
  }
}

function speechTask(value) {
  if (!value || value.model !== 'kokoro-q8' ||
      typeof value.input !== 'string' || !value.input.trim() ||
      value.input.length > 4096 || !voiceIds.includes(value.voice) ||
      !Number.isFinite(value.speed ?? 1) || (value.speed ?? 1) < .5 ||
      (value.speed ?? 1) > 2 || (value.response_format ?? 'wav') !== 'wav')
    throw new Error('Invalid Kokoro speech request')
  return { text: value.input, voice: value.voice, speed: value.speed ?? 1 }
}

function permittedOrigins(base, file) {
  if (!file) return base
  let descriptor
  try {
    descriptor = openSync(file, 'r')
    const bytes = Buffer.alloc(16385)
    const length = readSync(descriptor, bytes, 0, bytes.length, null)
    if (length > 16384) return base
    const saved = JSON.parse(bytes.subarray(0, length).toString('utf8')).origins
    if (!Array.isArray(saved)) return base
    return checkedOrigins([...base, ...saved])
  } catch { return base }
  finally { if (descriptor !== undefined) closeSync(descriptor) }
}

function serve(worker, origins, port, originsFile) {
  const server = createServer(async (req, res) => {
    const origin = req.headers.origin
    const host = req.headers.host
    const actualPort = server.address()?.port
    const permitted = ['127.0.0.1', 'localhost'].some(name =>
      host === name + ':' + actualPort) && (!origin ||
        permittedOrigins(origins, originsFile).has(origin))
    const respond = (status, data, type = 'application/json') => {
      if (res.destroyed) return
      if (permitted && origin) {
        res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Vary', 'Origin')
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
        res.setHeader('Access-Control-Allow-Private-Network', 'true')
      }
      res.writeHead(status, { 'Content-Type': type,
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      res.end(data)
    }
    if (!permitted) return respond(403)
    if (req.url !== '/v1/audio/speech') return respond(404)
    if (req.method === 'OPTIONS') return respond(204)
    if (req.method !== 'POST') return respond(405)
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
      return respond(415)
    let task
    try {
      let size = 0
      const chunks = []
      for await (const chunk of req) {
        size += chunk.length
        if (size > 65536) return respond(413)
        chunks.push(chunk)
      }
      task = speechTask(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    } catch { return respond(400, '{"error":"Invalid Kokoro speech request"}') }
    try { respond(200, await worker.synthesize(task), 'audio/wav') }
    catch { respond(503, '{"error":"Kokoro speech unavailable"}') }
  })
  server.requestTimeout = 15000
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

async function main() {
  const { values } = parseArgs({ options: {
    model: { type: 'string' }, backend: { type: 'string', default: 'auto' },
    port: { type: 'string', default: '6007' },
    origin: { type: 'string', multiple: true, default: [] },
    'parent-pid': { type: 'string' },
    'origins-file': { type: 'string' },
  } })
  if (!values.model || !['auto', 'cpu', 'gpu'].includes(values.backend) ||
      !(values.origin.length || values['origins-file']))
    throw new Error('Invalid Kokoro service options')
  const origins = checkedOrigins(values.origin)
  const worker = await createWorker(values.model, values.backend)
  let server
  try { server = await serve(worker, origins, Number(values.port),
    values['origins-file']) }
  catch (error) { worker.close(); throw error }
  let closing = false
  const shutdown = () => {
    if (closing) return
    closing = true
    clearInterval(parent)
    server.close()
    server.closeAllConnections?.()
    worker.close()
  }
  const parent = setInterval(() => {
    if (values['parent-pid'] && process.ppid !== Number(values['parent-pid']))
      shutdown()
  }, 1000)
  worker.child.once('close', () => {
    if (!closing) process.exitCode = 1
    shutdown()
  })
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  console.log('Kokoro ready at http://127.0.0.1:' + server.address().port +
    '/v1 (' + worker.backend + ')')
}
if (require.main === module) main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
module.exports = { speechTask, serve, permittedOrigins, createWorker, launchWorker,
  backendCandidates }
