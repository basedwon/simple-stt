// adapters/platform/clipboard.js

function createClipboard({ browser, document, host = () => null,
  shared: initialShared = null, automaticPaste = null } = {}) {
  let shared = initialShared
  let current = shared ? 'host' : 'browser'
  let manualChoice = false
  let sharedRevision = 0
  function connectionOwner() {
    return host() || (shared ? {
      capabilities: ['clipboard', ...(shared.supportsPaste
        ? ['native-paste'] : [])], clipboard: shared,
    } : null)
  }
  function attached() {
    const connection = connectionOwner()
    if (!connection?.capabilities.includes('clipboard')) {
      throw new Error('Host clipboard capability is not attached')
    }
    return connection.clipboard
  }
  function pasteTarget() {
    const connection = connectionOwner()
    return (automaticPaste ? automaticPaste() : current === 'host') &&
      connection?.capabilities.includes('clipboard') &&
      connection.capabilities.includes('native-paste') &&
      connection.clipboard?.supportsPaste === true &&
      typeof connection.clipboard.paste === 'function'
      ? connection.clipboard : null
  }
  async function writeBrowser(text, options = {}) {
    const value = String(text)
    if (options.synchronous && document?.execCommand &&
        document?.addEventListener) {
      // A trusted keyboard copy is synchronous: a page/extension reload
      // cannot interrupt it between the command and clipboard commitment.
      let written = false
      const copy = event => {
        if (!event.clipboardData) return
        event.clipboardData.setData('text/plain', value)
        event.preventDefault()
        written = true
      }
      document.addEventListener('copy', copy)
      try {
        if (document.execCommand('copy') && written) return
      } catch {} finally {
        document.removeEventListener('copy', copy)
      }
    }
    if (!browser?.writeText) throw new Error('Browser clipboard unavailable')
    return browser.writeText(value)
  }
  return {
    writeBrowser,
    setShared(next) {
      if (next !== shared) sharedRevision++
      shared = next
      if (next && !automaticPaste && current === 'browser' && !manualChoice)
        current = 'host'
      else if (!next && current === 'host' && !host())
        current = 'browser'
      return current
    },
    get current() { return current },
    get choices() {
      return !automaticPaste && connectionOwner()?.capabilities.includes('clipboard')
        ? ['browser', 'host'] : ['browser']
    },
    select(name) {
      if (!['browser', 'host'].includes(name)) {
        throw new Error('Unknown clipboard platform')
      }
      if (name === 'host' && automaticPaste)
        throw new Error('Copy and cut use the browser clipboard')
      if (name === 'host') attached()
      manualChoice = true
      current = name
      return current
    },
    get supportsPaste() {
      return Boolean(pasteTarget())
    },
    async paste (text, options) {
      const target = pasteTarget()
      if (!target) {
        const error = new Error('Host native paste capability is not selected')
        error.code = 'capability-not-granted'
        error.deliveryUncertain = false
        throw error
      }
      const revision = sharedRevision
      const outcome = await target.paste(text, options)
      if (revision !== sharedRevision) throw Object.assign(new Error(
        'Native service changed during delivery; inspect the target'), {
        code: 'native-owner-changed', deliveryUncertain: true,
      })
      return outcome
    },
    async read() {
      if (current === 'host') return attached().read()
      if (!browser?.readText) throw new Error('Browser clipboard unavailable')
      return browser.readText()
    },
    async write(text, options) {
      if (current === 'host') return attached().write(String(text))
      return writeBrowser(text, options)
    },
  }
}

export { createClipboard }
