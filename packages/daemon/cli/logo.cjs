// packages/daemon/cli/logo.cjs

const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')

const ESC = '\x1b'
const REPLY_LIMIT = 64
const REPLY_WAIT = 200
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const LOGO = path.resolve(__dirname,
  '../assets/simple-stt-logo.png')

function sixelSupported(reply) {
  const match = /^\x1b\[\?([\d;]*)c/.exec(reply)
  return Boolean(match?.[1].split(';').includes('4'))
}

function probeSixel(options = {}) {
  const { input, write, timers = {}, wait = 200, signal } = options
  const timer = timers.setTimeout || setTimeout
  const clear = timers.clearTimeout || clearTimeout
  if (!input?.on || typeof write !== 'function') return Promise.resolve(false)
  return new Promise(resolve => {
    let pending = ''
    let timeout
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      if (timeout !== undefined) clear(timeout)
      input.off?.('data', reply)
      signal?.removeEventListener?.('abort', aborted)
      resolve(value)
    }
    const aborted = () => finish(false)
    const reply = chunk => {
      pending = (pending + Buffer.from(chunk).toString('latin1')).slice(-64)
      const match = /\x1b\[\?([\d;]*)c/.exec(pending)
      if (match) finish(match[1].split(';').includes('4'))
    }
    if (signal?.aborted) return finish(false)
    input.on('data', reply)
    signal?.addEventListener?.('abort', aborted, { once: true })
    timeout = timer(() => finish(false), wait)
    try { write(`${ESC}[c`) } catch (_) { finish(false) }
  })
}

function probeCellSize(options = {}) {
  const { input, write, timers = {}, wait = 200, signal } = options
  const later = timers.setTimeout || setTimeout
  const clear = timers.clearTimeout || clearTimeout
  if (!input?.on || typeof write !== 'function') return Promise.resolve(null)
  return new Promise(resolve => {
    let pending = ''
    let timeout
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      if (timeout !== undefined) clear(timeout)
      input.off?.('data', reply)
      signal?.removeEventListener?.('abort', aborted)
      resolve(value)
    }
    const aborted = () => finish(null)
    const reply = chunk => {
      pending = (pending + Buffer.from(chunk).toString('latin1')).slice(-64)
      const match = /\x1b\[6;(\d+);(\d+)t/.exec(pending)
      if (!match) return
      const height = Number(match[1])
      const width = Number(match[2])
      if (height > 0 && height <= 256 && width > 0 && width <= 256)
        finish({ width, height })
    }
    if (signal?.aborted) return finish(null)
    input.on('data', reply)
    signal?.addEventListener('abort', aborted, { once: true })
    timeout = later(() => finish(null), wait)
    try { write(`${ESC}[16t`) } catch (_) { finish(null) }
  })
}

function png(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 1024 * 1024 ||
      !bytes.subarray(0, 8).equals(PNG))
    throw new Error('Logo is not a PNG')
  let offset = 8
  let width
  let height
  const chunks = []
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    const end = offset + 12 + length
    if (end > bytes.length) throw new Error('Logo PNG is truncated')
    const data = bytes.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      if (data[8] !== 8 || data[9] !== 6 || data[10] || data[11] || data[12])
        throw new Error('Logo PNG must be non-interlaced RGBA')
    }
    if (type === 'IDAT') chunks.push(data)
    if (type === 'IEND') break
    offset = end
  }
  if (!width || !height || width > 1024 || height > 1024 || !chunks.length)
    throw new Error('Logo PNG is invalid')
  const raw = zlib.inflateSync(Buffer.concat(chunks), {
    maxOutputLength: (width * 4 + 1) * height,
  })
  const stride = width * 4
  if (raw.length !== (stride + 1) * height)
    throw new Error('Logo PNG is invalid')
  const pixels = Buffer.alloc(stride * height)
  let source = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[source++]
    const row = pixels.subarray(y * stride, (y + 1) * stride)
    for (let x = 0; x < stride; x++) {
      const value = raw[source++]
      const left = x >= 4 ? row[x - 4] : 0
      const up = y ? pixels[(y - 1) * stride + x] : 0
      const diagonal = y && x >= 4 ? pixels[(y - 1) * stride + x - 4] : 0
      if (filter === 0) row[x] = value
      else if (filter === 1) row[x] = (value + left) & 255
      else if (filter === 2) row[x] = (value + up) & 255
      else if (filter === 3)
        row[x] = (value + Math.floor((left + up) / 2)) & 255
      else if (filter === 4) {
        const p = left + up - diagonal
        const near = Math.abs(p - left) <= Math.abs(p - up) &&
          Math.abs(p - left) <= Math.abs(p - diagonal) ? left :
          Math.abs(p - up) <= Math.abs(p - diagonal) ? up : diagonal
        row[x] = (value + near) & 255
      } else throw new Error('Logo PNG filter is unsupported')
    }
  }
  return { width, height, pixels }
}

function scaled(image, width, height) {
  const pixels = []
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const left = x * image.width / width
      const right = (x + 1) * image.width / width
      const top = y * image.height / height
      const bottom = (y + 1) * image.height / height
      const rgb = [0, 0, 0]
      let alpha = 0
      // Area resampling in premultiplied alpha: transparent RGB never becomes
      // an opaque dark fringe. No nearest-neighbour islands or dithering.
      for (let sy = Math.floor(top); sy < Math.ceil(bottom); sy++) {
        const dy = Math.min(sy + 1, bottom) - Math.max(sy, top)
        for (let sx = Math.floor(left); sx < Math.ceil(right); sx++) {
          const area = dy * (Math.min(sx + 1, right) - Math.max(sx, left))
          const source = (sy * image.width + sx) * 4
          const weight = area * image.pixels[source + 3] / 255
          alpha += weight
          for (let channel = 0; channel < 3; channel++)
            rgb[channel] += image.pixels[source + channel] * weight
        }
      }
      const coverage = alpha / ((right - left) * (bottom - top))
      pixels.push(coverage < 0.5 ? null : rgb.map(value =>
        Math.round(value / alpha)))
    }
  }
  return pixels
}

function palette(pixels) {
  const colors = new Map()
  for (const pixel of pixels) {
    if (!pixel) continue
    const color = pixel.map(value => Math.min(255, Math.round(value / 16) * 16))
    const key = color.join(',')
    colors.set(key, (colors.get(key) || 0) + 1)
  }
  return [...colors.entries()].sort((one, two) => two[1] - one[1]).slice(0, 64)
    .map(([key]) => key.split(',').map(Number))
}

function nearest(pixel, colors) {
  let selected = 0
  let distance = Infinity
  for (let index = 0; index < colors.length; index++) {
    const color = colors[index]
    const next = color.reduce((sum, value, channel) => sum +
      (value - pixel[channel]) ** 2, 0)
    if (next < distance) {
      distance = next
      selected = index
    }
  }
  return selected
}

function sixel(image, width = 24, height = 24) {
  const pixels = scaled(image, width, height)
  const colors = palette(pixels)
  if (!colors.length) throw new Error('Logo PNG has no visible pixels')
  const indexed = pixels.map(pixel => pixel ? nearest(pixel, colors) : -1)
  const define = colors.map((color, index) => `#${index};2;${color.map(value =>
    Math.round(value * 100 / 255)).join(';')}`).join('')
  // P2=1 preserves the PNG's transparent background in the terminal.
  let data = `${ESC}P0;1q${define}"1;1;${width};${height}`
  for (let top = 0; top < height; top += 6) {
    for (let color = 0; color < colors.length; color++) {
      data += `#${color}`
      for (let x = 0; x < width; x++) {
        let bits = 0
        for (let bit = 0; bit < 6 && top + bit < height; bit++) {
          if (indexed[(top + bit) * width + x] === color) bits |= 1 << bit
        }
        data += String.fromCharCode(63 + bits)
      }
      if (color + 1 < colors.length) data += '$'
    }
    if (top + 6 < height) data += '-'
  }
  return `${data}${ESC}\\`
}

const cached = new Map()
let artwork

function logoSixel(size = 24) {
  if (!Number.isSafeInteger(size) || size < 1 || size > 128)
    throw new Error('Unsupported logo size')
  if (cached.has(size)) return cached.get(size)
  let value = null
  try {
    artwork ||= png(fs.readFileSync(LOGO))
    value = sixel(artwork, size, size)
  } catch (_) { /* A missing artwork must not prevent terminal restoration. */ }
  cached.set(size, value)
  return value
}

function filterTerminalReplies(input, timers = {}) {
  const later = timers.immediate || setImmediate
  const clearLater = timers.clearImmediate || clearImmediate
  const timer = timers.setTimeout || setTimeout
  const clear = timers.clearTimeout || clearTimeout
  let pending = ''
  let replying = false
  let timeout = null
  const immediates = new Set()
  let discarding = false
  let stopped = false
  const stop = () => {
    pending = ''
    replying = false
    discarding = false
    if (timeout) clear(timeout)
    timeout = null
  }
  const wait = value => {
    if (value.length > REPLY_LIMIT) {
      pending = ''
      discarding = true
    } else pending = value
    replying = true
    if (!timeout) timeout = timer(stop, REPLY_WAIT)
  }
  const finish = (value, length) => {
    const typed = value.slice(length)
    if (timeout) clear(timeout)
    timeout = null
    pending = ''
    discarding = false
    replying = true
    const immediate = later(() => {
      immediates.delete(immediate)
      if (stopped) return
      replying = false
      if (typed) input.unshift?.(Buffer.from(typed, 'latin1'))
    })
    immediates.add(immediate)
  }
  const data = chunk => {
    const value = pending + Buffer.from(chunk).toString('latin1')
    if (discarding) {
      const end = /\x07|\x1b\\/.exec(value)
      return end ? finish(value, end.index + end[0].length) : wait(value)
    }
    const csi = /^\x1b\[[\d;?]*[Rcnty]/.exec(value)
    if (csi) return finish(value, csi[0].length)
    if (/^\x1b[\]P^_X]/.test(value)) {
      const end = /\x07|\x1b\\/.exec(value)
      return end ? finish(value, end.index + end[0].length) : wait(value)
    }
    // A reply can split before its introducer. Keep the leading Escape
    // pending within readline's own Escape delay, so its body never becomes
    // connection/quit keys. An ordinary Escape still reaches readline.
    if (value === ESC || /^\x1b\[[\d;?]*$/.test(value)) return wait(value)
    stop()
  }
  input.on?.('data', data)
  return Object.freeze({
    isReplying: () => replying,
    stop: () => {
      stopped = true
      stop()
      for (const immediate of immediates) clearLater(immediate)
      immediates.clear()
      input.off?.('data', data)
    },
  })
}

module.exports = {
  logoSixel, png, probeSixel, probeCellSize, sixel, sixelSupported, scaled,
  filterTerminalReplies,
}
