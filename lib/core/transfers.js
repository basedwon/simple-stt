// lib/core/transfers.js

export const MAX_CHUNK_SIZE = 9999

export function splitTransferText(value, requested = MAX_CHUNK_SIZE) {
  const text = String(value || '')
  const limit = Math.max(1, Math.min(MAX_CHUNK_SIZE,
    Math.floor(Number(requested) || MAX_CHUNK_SIZE)))
  const chunks = []
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + limit, text.length)
    const last = text.charCodeAt(end - 1)
    const next = text.charCodeAt(end)
    if (end < text.length && last >= 0xd800 && last <= 0xdbff &&
        next >= 0xdc00 && next <= 0xdfff) end -= 1
    if (end === start) {
      throw new RangeError('Chunk limit is too small for a Unicode character')
    }
    chunks.push(text.slice(start, end))
    start = end
  }
  return chunks
}

export function normalizeDelivery(result) {
  if (result === false || result?.ok === false ||
      result?.deliveryUncertain === true || result?.partial === true) {
    const count = Number(result?.deliveredChunks || 0)
    const deliveredChunks = Number.isInteger(count) && count > 0 ? count : 0
    return { ok: false, partial: result?.partial === true || deliveredChunks > 0,
      deliveredChunks,
      ...(typeof result?.deliveryUncertain === 'boolean'
        ? { deliveryUncertain: result.deliveryUncertain } : {}),
      ...(typeof result?.code === 'string' ? { code: result.code } : {}),
      ...(typeof result?.requestId === 'string' &&
          /^[A-Za-z0-9_.:-]{1,128}$/.test(result.requestId)
        ? { requestId: result.requestId } : {}),
      error: result?.error || 'Delivery failed' }
  }
  return { ok: true, result }
}

// Conflicting success/failure fields are an uncertain acknowledgement, never
// permission to consume the source. Key/pacing acknowledgement is not readback.
export function isCompletePasteReceipt(receipt, expectedChunks) {
  return Number.isSafeInteger(expectedChunks) && expectedChunks > 0 &&
    receipt?.ok === true && receipt.pasted === true &&
    receipt.acknowledged === true && receipt.chunkCount === expectedChunks &&
    receipt.deliveryUncertain !== true && receipt.partial !== true &&
    !receipt.error && (receipt.deliveredChunks === undefined ||
      receipt.deliveredChunks === expectedChunks)
}
