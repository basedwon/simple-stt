// lib/core/workspace-transfer.js

import { snapshot } from './workspace-state.js'
import { historyEntry, retireDraftHistory } from './history.js'
import { normalizeDelivery, splitTransferText } from './transfers.js'
import { appendWithBoundary, splitParagraph, visibleText } from './transcript.js'

function removeFinalPrefix(text, finalText) {
  const source = String(text || '')
  const final = String(finalText || '').trim()
  if (!final) return source
  const leading = source.match(/^\s*/)?.[0] || ''
  const trimmed = source.slice(leading.length)
  if (trimmed === final) return ''
  if (trimmed.startsWith(`${final} `)) return trimmed.slice(final.length + 1)
  return source
}

function createWorkspaceTransfer({
  state, now, defaultDeliver, sealEdit, log, emit, pushUndo,
  recordUnchangedExposures, markSealed, rebaseSegments, resolveTarget, canTransfer, transferTrailingSpace = false,
}) {
  let transferTail = Promise.resolve()
  let transferPending = false

  async function performTransfer(options) {
    sealEdit()
    const all = Boolean(options.all)
    const beforeCommitted = state.committedText
    const beforeInterim = state.interimText
    const displayed = visibleText(state)
    const portion = all ? { head: '', latest: displayed.trim() } :
      splitParagraph(displayed)
    const payload = portion.latest
    const output = payload && transferTrailingSpace ? payload + ' ' : payload
    if (!payload) return { ok: false, empty: true }
    const target = (!options.deliver && resolveTarget?.(state)) ||
      options.target || state.targets.find(item =>
      item.id === state.selectedTargetId) || null
    const deliver = options.deliver || defaultDeliver
    if (typeof deliver !== 'function') {
      return { ok: false, error: 'No delivery adapter is configured' }
    }
    if (canTransfer && !canTransfer())
      return { ok: false, busy: true, error: 'Another draft is delivering' }
    state.transferring = true
    emit('transfer-start')
    let delivery
    let chunks
    try {
      chunks = splitTransferText(output, state.chunkLimit)
      delivery = normalizeDelivery(await deliver(output, {
        chunks, chunkLimit: state.chunkLimit, target, all,
      }))
    } catch (err) {
      delivery = normalizeDelivery({ ok: false,
        error: err?.message || 'Delivery failed', code: err?.code,
        requestId: err?.requestId,
        partial: err?.partial, deliveredChunks: err?.deliveredChunks,
        deliveryUncertain: err?.deliveryUncertain })
    }
    state.transferring = false
    if (!delivery.ok) {
      const retained = historyEntry('sent', payload, {
        text: payload, target, all, kind: 'sent', source: 'sent',
        provider: String(state.session?.providerId || ''),
        outcome: delivery.deliveryUncertain ? 'uncertain'
          : delivery.partial ? 'partial' : 'failed',
        deliveredChunks: delivery.deliveredChunks || 0,
        ...(delivery.deliveryUncertain ? { deliveryUncertain: true } : {}),
        ...(delivery.code ? { code: delivery.code } : {}),
        ...(delivery.requestId ? { requestId: delivery.requestId } : {}),
        error: delivery.error,
      }, now)
      state.sentLog.unshift(retained)
      state.sentLog = state.sentLog.slice(0, 500)
      log('transfer failed', payload, { partial: delivery.partial,
        deliveryUncertain: delivery.deliveryUncertain === true })
      emit('transfer-failed', { retained })
      return { ...delivery, historyId: retained.id }
    }
    const unchangedBase = state.committedText.startsWith(beforeCommitted)
    let recovery
    if (unchangedBase) {
      sealEdit()
      recovery = snapshot(state)
      const deliveredStart = displayed.lastIndexOf(payload)
      if (deliveredStart >= 0) {
        recordUnchangedExposures({
          start: deliveredStart,
          end: deliveredStart + payload.length,
        })
      }
      const transferBefore = visibleText(state)
      let suffix = state.committedText.slice(beforeCommitted.length)
      suffix = removeFinalPrefix(suffix, beforeInterim)
      state.committedText = all
        ? suffix.replace(/^\s+/, '')
        : (portion.head ? `${portion.head}${suffix ? `\n\n${suffix.replace(/^\s+/, '')}` : ''}` :
          suffix.replace(/^\s+/, ''))
      if (state.interimText === beforeInterim) {
        const pending = state.pendingText
        markSealed(beforeInterim)
        state.interimText = ''
        state.interimSource = {}
        state.pendingText = ''
        if (pending) {
          state.committedText = appendWithBoundary(state.committedText, pending)
        }
      }
      rebaseSegments(transferBefore, visibleText(state))
      retireDraftHistory(state)
      pushUndo(recovery)
    }
    const acknowledgement = delivery.result?.acknowledged === true
      ? { acknowledged: true, verified: delivery.result.verified === true } : {}
    const retained = historyEntry('sent', payload, {
      text: payload, target, all, kind: 'sent', source: 'sent',
      provider: String(state.session?.providerId || ''),
      outcome: 'delivered', chunks: chunks.length, ...acknowledgement,
    }, now)
    state.sentLog.unshift(retained)
    state.sentLog = state.sentLog.slice(0, 500)
    log(all ? 'send draft' : 'send paragraph', payload, {
      ...(recovery ? { before: recovery } : {}), target,
    })
    emit('transfer', { retained })
    return { ok: true, chunks: chunks.length, target, ...acknowledgement }
  }

  function startTransfer(options = {}) {
    transferPending = true
    const result = performTransfer(options)
    transferTail = result.catch(() => {}).finally(() => {
      transferPending = false
    })
    return result
  }

  async function transferSpeechCommand(all = false) {
    if (transferPending) await transferTail
    return startTransfer({ all })
  }

  function transfer(options = {}) {
    if (transferPending) return Promise.resolve({ ok: false, busy: true })
    return startTransfer(options)
  }

  return {
    transfer, transferSpeechCommand, settle: () => transferTail,
  }
}

export { createWorkspaceTransfer }
