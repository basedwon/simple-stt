// lib/editor/scroll-position.js

function scrollEdges(element, threshold = 2) {
  const max = Math.max(0, Number(element.scrollHeight || 0) -
    Number(element.clientHeight || 0))
  const top = Math.max(0, Number(element.scrollTop || 0))
  return {
    atTop: top <= threshold,
    atBottom: max - top <= threshold,
  }
}

// Layout growth increases scrollHeight before ResizeObserver arrives. A
// scroll event at the same scrollTop is not a request to stop following.
// Only an actual upward movement away from the bottom disengages follow.
function followAfterScroll(element, previousTop, following, threshold = 48) {
  const top = Math.max(0, Number(element.scrollTop || 0))
  const max = Math.max(0, Number(element.scrollHeight || 0) -
    Number(element.clientHeight || 0))
  if (max - top <= threshold) return true
  if (top < previousTop - 2) return false
  return following
}

// Observe real content geometry rather than forcing a scroll for every
// recognized character. A hidden layout mirror owns its natural text height.
function observeContentGrowth(content, onGrow, {
  ResizeObserver: Observer = globalThis.ResizeObserver,
  isVisible = () => true,
} = {}) {
  if (!content || typeof Observer !== 'function') return () => {}
  let active = true
  let previous = isVisible() ? content.offsetHeight : null
  const observer = new Observer(() => {
    if (!active || !isVisible()) return
    const height = content.offsetHeight
    if (previous !== null && height > previous) onGrow(height, previous)
    previous = height
  })
  observer.observe(content)
  return () => {
    active = false
    observer.disconnect()
  }
}

function followObservedGrowth(element, content, {
  isFollowing = () => true,
  isVisible = () => true,
  onFollow = () => {},
  ResizeObserver = globalThis.ResizeObserver,
} = {}) {
  return observeContentGrowth(content, () => {
    if (!isFollowing()) return
    element.scrollTop = element.scrollHeight
    onFollow(element.scrollTop)
  }, { ResizeObserver, isVisible })
}

// Drives the textarea itself; prop echoes must not reset intermediate frames.
function createScrollAnimator(element, {
  request = callback => requestAnimationFrame(callback),
  cancel = handle => cancelAnimationFrame(handle),
  duration = 420,
} = {}) {
  let frame = null
  let active = false

  function stop() {
    active = false
    if (frame !== null) cancel(frame)
    frame = null
  }

  function moveTo(edge) {
    stop()
    const start = element.scrollTop
    const max = Math.max(0, element.scrollHeight - element.clientHeight)
    const target = edge === 'top' ? 0 : max
    if (Math.abs(target - start) <= 2) {
      element.scrollTop = target
      return
    }
    active = true
    let started = null
    function step(time) {
      if (!active) return
      if (started === null) started = time
      const t = Math.min(1, Math.max(0, (time - started) / duration))
      const eased = 1 - (1 - t) ** 3
      element.scrollTop = start + (target - start) * eased
      if (t < 1) frame = request(step)
      else {
        element.scrollTop = target
        active = false
        frame = null
      }
    }
    frame = request(step)
  }

  return {
    moveTo, stop,
    get active() { return active },
  }
}

export {
  createScrollAnimator, followAfterScroll, followObservedGrowth,
  observeContentGrowth, scrollEdges,
}
