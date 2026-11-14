// lib/runtime/delivery.js

import { isCompletePasteReceipt, splitTransferText } from '../core/transfers.js'

// A transfer submits one complete transaction. The privileged owner alone
// sequences native clipboard writes and paste keys; the client never retries.
function clipboardDelivery(clipboard) {
  return async (text, options = {}) => {
    if (options.target?.channel !== 'native-paste') {
      if (!clipboard?.write) throw new Error('No clipboard writer configured')
      return clipboard.write(text, options)
    }
    if (clipboard?.supportsPaste !== true ||
        typeof clipboard.paste !== 'function') {
      throw Object.assign(new Error(
        'Select an attached host with clipboard and native-paste capabilities',
      ), { code: 'capability-not-granted', deliveryUncertain: false })
    }
    const chunkLimit = options.chunkLimit ?? 9999
    const chunks = options.chunks || splitTransferText(text, chunkLimit)
    let receipt
    try {
      receipt = await clipboard.paste(text, { chunkLimit })
    } catch (cause) {
      throw Object.assign(new Error(cause?.message || 'Native delivery failed'), {
        code: cause?.code || 'native-delivery-failed',
        requestId: cause?.requestId,
        deliveryUncertain: cause?.deliveryUncertain !== false,
        deliveredChunks: cause?.deliveredChunks || 0,
      })
    }
    if (receipt?.ok === false) {
      return { ...receipt, deliveryUncertain: receipt.deliveryUncertain !== false }
    }
    if (!isCompletePasteReceipt(receipt, chunks.length)) {
      throw Object.assign(new Error(
        'Native acknowledgement is incomplete; inspect the destination',
      ), { code: 'native-acknowledgement-invalid', deliveryUncertain: true })
    }
    // This confirms the worker's complete key/pacing sequence, not the editor.
    return { ...receipt, acknowledged: true, verified: false }
  }
}

export { clipboardDelivery }
