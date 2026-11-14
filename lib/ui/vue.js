// lib/ui/vue.js

import { getCurrentScope, onScopeDispose, readonly, shallowRef } from 'vue'

// Presentation projection only. The controller remains the sole state owner.
function useSimpleStt(controller, { dispose = false } = {}) {
  const state = shallowRef(controller.state)
  const event = shallowRef({ type: 'snapshot' })
  const unsubscribe = controller.subscribe((value, change) => {
    state.value = value
    event.value = change
  })
  let stopped = false
  function stop() {
    if (stopped) return
    stopped = true
    unsubscribe()
    if (dispose) return controller.dispose()
  }
  if (getCurrentScope()) onScopeDispose(stop)
  return { state: readonly(state), event: readonly(event), controller, stop }
}

export { useSimpleStt }
