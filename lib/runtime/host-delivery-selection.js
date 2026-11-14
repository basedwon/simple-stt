// lib/runtime/host-delivery-selection.js

function automaticPasteTarget(state, clipboard) {
  const channel = clipboard.supportsPaste ? 'native-paste' : 'clipboard'
  return state.targets.find(target => target.channel === channel) || {
    id: channel, channel, name: channel === 'native-paste'
      ? 'Focused app' : 'Clipboard',
  }
}

function createHostDeliverySelection(stt) {
  if (stt.automaticNativePaste) return {
    current: () => automaticPasteTarget(stt.state, stt.clipboard).channel,
    target: () => automaticPasteTarget(stt.state, stt.clipboard),
    visible: () => false, choices: () => [],
  }
  let selecting = false
  const current = () => stt.state.targets.find(target =>
    target.id === stt.state.selectedTargetId)?.channel || 'clipboard'
  const available = () => stt.clipboard.supportsPaste === true
  return {
    current,
    visible: () => available() || current() === 'native-paste',
    choices: () => [
      { id: 'clipboard', name: 'Clipboard' },
      { id: 'native-paste', name: 'Focused app',
        props: { disabled: !available() } },
    ],
    async select(channel) {
      if (stt.state.disposed) throw failure('workspace-closed',
        'The dictation workspace is closed')
      if (selecting || stt.state.transferring) throw failure('destination-busy',
        'Finish the current delivery before changing its destination')
      if (!['clipboard', 'native-paste'].includes(channel))
        throw failure('invalid-destination', 'Choose an available destination')
      if (channel === 'native-paste' && !available())
        throw failure('capability-not-granted',
          'Select an attached local service with foreground paste')
      selecting = true
      try {
        const targets = stt.state.targets
        let target = targets.find(item => item.channel === channel)
        if (!target) {
          if (targets.length >= 4) throw failure('destination-limit',
            'The workspace already has four destinations')
          let id = channel
          for (let suffix = 1; targets.some(item => item.id === id); suffix++)
            id = channel + '-' + suffix
          target = { id, channel, name: channel === 'native-paste'
            ? 'Focused app' : 'Clipboard' }
          stt.setTargets([...targets, target])
        }
        stt.selectTarget(target.id)
        await stt.save()
        if (stt.state.persistence?.status !== 'saved')
          throw failure('workspace-unsaved',
            'The destination could not be saved; keep this workspace open')
        return channel
      } finally {
        selecting = false
      }
    },
  }
}

function failure(code, message) {
  return Object.assign(new Error(message), {
    code, deliveryUncertain: false,
  })
}

export { automaticPasteTarget, createHostDeliverySelection }
