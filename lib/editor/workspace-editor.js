// lib/editor/workspace-editor.js

import {
  reconcileSpeechSelection, speechTypingBoundary,
} from './selection.js'
import {
  createScrollAnimator, followAfterScroll, observeContentGrowth, scrollEdges,
} from './scroll-position.js'
import { restoreEditorFocus } from './focus-routing.js'

function defaultSchedule(callback) {
  if (typeof globalThis.queueMicrotask === 'function') {
    globalThis.queueMicrotask(callback)
    return
  }
  Promise.resolve().then(callback)
}

function defaultRequest(callback) {
  if (typeof globalThis.requestAnimationFrame === 'function')
    return globalThis.requestAnimationFrame(callback)
  return globalThis.setTimeout(() => callback(Date.now()), 16)
}

function defaultCancel(handle) {
  if (typeof globalThis.cancelAnimationFrame === 'function') {
    globalThis.cancelAnimationFrame(handle)
    return
  }
  globalThis.clearTimeout(handle)
}

function stateText(state, fallback = '') {
  if (Object.hasOwn(state, 'text')) return String(state.text ?? '')
  if (Object.hasOwn(state, 'modelValue')) return String(state.modelValue ?? '')
  return fallback
}

function createEditorBinding(options = {}) {
  const onEdit = options.onEdit
  const onSelection = options.onSelection
  const onViewport = options.onViewport
  const onText = options.onText
  const onEdges = options.onEdges
  const schedule = options.schedule || defaultSchedule
  const request = options.request || defaultRequest
  const cancel = options.cancel || defaultCancel
  const ResizeObserver = options.ResizeObserver
  let scope = options.scope || null
  let input = null
  let measure = null
  let animator = null
  let disconnectGrowth = () => {}
  let unsubscribe = () => {}
  let controller = null
  let bound = false
  let disposed = false
  let composing = false
  let following = true
  let scrollTop = 0
  let text = ''
  let speechTailBase = ''
  let lastSpeechRevision = 0
  let edges = { atTop: true, atBottom: true }
  let selection = { start: 0, end: 0, direction: 'none' }
  let selectionVersion = 0
  let layoutPending = false
  let visibleUpdate = null
  let layoutQueued = false
  let actualHeight = null

  function hiddenLayout() {
    if (!scope?.hidden) return false
    layoutPending = true
    return true
  }

  function emitSelection() {
    const value = { ...selection }
    if (onSelection) onSelection(value)
    else controller?.setSelection?.({
      selectionStart: value.start,
      selectionEnd: value.end,
    })
  }

  function emitEdit(textValue, isComposing = false) {
    const value = {
      text: textValue,
      composing: isComposing,
      selectionStart: selection.start,
      selectionEnd: selection.end,
    }
    if (onEdit) onEdit(value)
    else controller?.edit?.(textValue, value)
    emitSelection()
  }

  function emitViewport() {
    onViewport?.({ scrollTop, following })
  }

  function updateEdges() {
    if (!input || hiddenLayout()) return edges
    edges = scrollEdges(input)
    onEdges?.({ ...edges })
    return edges
  }

  function rememberSelection(event) {
    const element = event?.target || input
    if (!element) return
    selectionVersion++
    selection = {
      start: Number(element.selectionStart || 0),
      end: Number(element.selectionEnd || 0),
      direction: element.selectionDirection || 'none',
    }
    if (!hiddenLayout()) scrollTop = Number(element.scrollTop || 0)
  }

  function restoreSelection(choice = null) {
    const version = selectionVersion
    schedule(() => {
      if (disposed || !input || selectionVersion !== version) return
      const tail = choice?.tail === true
      const size = input.value.length
      const start = tail ? size : Math.min(selection.start, size)
      const end = tail ? size : Math.min(selection.end, size)
      if (tail) {
        selection = { start, end, direction: 'none' }
        emitSelection()
      }
      if (hiddenLayout()) {
        selection = { ...selection, start, end }
        return
      }
      if (scope?.activeElement !== input) return
      const beforeScroll = input.scrollTop
      if (input.selectionStart !== start || input.selectionEnd !== end) {
        input.setSelectionRange(start, end,
          tail ? 'none' : selection.direction)
      }
      if (input.scrollTop !== beforeScroll)
        input.scrollTop = beforeScroll
    })
  }

  function mirrorText() {
    return !text || text.endsWith('\n') ? text + '\u200b' : text
  }

  function syncMirror() {
    if (!measure || hiddenLayout()) return
    if (measure.style && Number(input?.clientWidth) > 0)
      measure.style.width = input.clientWidth + 'px'
    measure.textContent = mirrorText()
  }

  function followActualGrowth() {
    if (!input || hiddenLayout() || disposed) return
    const height = input.scrollHeight
    const grew = actualHeight !== null && height > actualHeight
    actualHeight = height
    if (!grew || !following || animator?.active) return
    input.scrollTop = height
    scrollTop = input.scrollTop
    updateEdges()
    emitViewport()
  }

  function publishText() {
    syncMirror()
    onText?.(text)
    if (!hiddenLayout() && !layoutQueued) {
      layoutQueued = true
      schedule(() => {
        layoutQueued = false
        followActualGrowth()
      })
    }
  }

  function visibilityChange() {
    if (disposed || !input) return
    if (hiddenLayout()) {
      animator?.stop()
      return
    }
    if (!layoutPending || visibleUpdate) return
    const update = {}
    visibleUpdate = update
    schedule(() => {
      if (visibleUpdate !== update) return
      visibleUpdate = null
      if (disposed || !input || hiddenLayout()) return
      layoutPending = false
      syncMirror()
      actualHeight = input.scrollHeight
      input.scrollTop = following ? input.scrollHeight : scrollTop
      scrollTop = Number(input.scrollTop || 0)
      restoreSelection()
      updateEdges()
      emitViewport()
    })
  }

  function update(next = {}) {
    if (disposed) return
    if (composing) return
    const rawText = stateText(next, speechTailBase || text)
    const speechUpdate = Boolean(next.speechRevision &&
      next.speechRevision === next.changeRevision &&
      (next.speechRevision !== lastSpeechRevision ||
        rawText !== speechTailBase && rawText !== text))
    if (speechUpdate) lastSpeechRevision = next.speechRevision
    if (speechUpdate && rawText && !/\s$/.test(rawText))
      speechTailBase = rawText
    else if (rawText !== speechTailBase) speechTailBase = ''
    const nextText = speechTailBase ? rawText + ' ' : rawText
    const sameFocusedText = input && scope?.activeElement === input &&
      nextText === text
    if (!sameFocusedText && Object.hasOwn(next, 'selectionStart'))
      selection.start = Number(next.selectionStart || 0)
    if (!sameFocusedText && Object.hasOwn(next, 'selectionEnd'))
      selection.end = Number(next.selectionEnd || 0)
    if (Object.hasOwn(next, 'following')) following = Boolean(next.following)
    if (Object.hasOwn(next, 'scrollTop')) {
      scrollTop = Number(next.scrollTop || 0)
      if (input && !hiddenLayout() && !animator?.active &&
          scope?.activeElement !== input &&
          Math.abs(input.scrollTop - scrollTop) > 2)
        input.scrollTop = scrollTop
    }
    if (!Object.hasOwn(next, 'text') && !Object.hasOwn(next, 'modelValue'))
      return
    if (composing) return
    if (nextText === text) return
    const choice = input && reconcileSpeechSelection({
      previous: text,
      next: nextText,
      start: scope?.hidden ? selection.start : input.selectionStart,
      end: scope?.hidden ? selection.end : input.selectionEnd,
      forceTail: speechUpdate,
    })
    text = nextText
    if (input) {
      const top = hiddenLayout() ? null : input.scrollTop
      input.value = text
      if (top !== null && input.scrollTop !== top) input.scrollTop = top
    }
    publishText()
    restoreSelection(choice)
    schedule(updateEdges)
  }

  function startComposition(event) {
    speechTailBase = ''
    composing = true
    rememberSelection(event)
    emitEdit(event.target.value, true)
  }

  function finishComposition(event) {
    composing = false
    rememberSelection(event)
    text = event.target.value
    publishText()
    emitEdit(text, false)
  }

  function updateDraft(event) {
    const element = event.target
    if (!composing) {
      const caret = element.selectionStart
      if (event.inputType === 'insertFromPaste' && caret > 0 &&
          !/\s$/.test(element.value.slice(0, caret))) {
        if (/^ /.test(element.value.slice(caret))) {
          element.setSelectionRange(caret + 1, caret + 1)
        } else {
          element.value = element.value.slice(0, caret) + ' ' +
            element.value.slice(caret)
          element.setSelectionRange(caret + 1, caret + 1)
        }
      }
      const boundary = speechTypingBoundary({
        spoken: speechTailBase,
        value: element.value,
        caret: element.selectionStart,
        inputType: event.inputType,
      })
      if (boundary) {
        element.value = boundary.value
        element.setSelectionRange(boundary.caret, boundary.caret)
      }
    }
    const keepBoundary = Boolean(speechTailBase && !composing &&
      element.selectionStart < element.value.length &&
      element.value.endsWith(' '))
    speechTailBase = keepBoundary ? element.value.slice(0, -1) : ''
    rememberSelection(event)
    text = element.value
    publishText()
    emitEdit(keepBoundary ? speechTailBase : text, composing)
  }

  function updateFollow(event) {
    if (hiddenLayout()) return
    const element = event.target
    following = followAfterScroll(element, scrollTop, following)
    scrollTop = element.scrollTop
    updateEdges()
    emitViewport()
  }

  function cancelAnimatedScroll() {
    animator?.stop()
  }

  function select(event) {
    rememberSelection(event)
    emitSelection()
  }

  const listeners = {
    beforeinput: rememberSelection,
    compositionend: finishComposition,
    compositionstart: startComposition,
    input: updateDraft,
    keydown: cancelAnimatedScroll,
    pointerdown: cancelAnimatedScroll,
    pointerup: select,
    keyup: select,
    scroll: updateFollow,
    select,
    wheel: cancelAnimatedScroll,
  }

  function detach() {
    if (!bound || !input) return
    visibleUpdate = null
    actualHeight = null
    layoutPending = false
    scope?.removeEventListener?.('visibilitychange', visibilityChange)
    for (const [type, listener] of Object.entries(listeners))
      input.removeEventListener(type, listener)
    disconnectGrowth()
    disconnectGrowth = () => {}
    animator?.stop()
    animator = null
    bound = false
  }

  function bind(elements = {}) {
    if (disposed) return api
    detach()
    input = elements.input || options.input || null
    measure = elements.measure || elements.contentMeasure ||
      options.measure || options.contentMeasure || null
    if (!input) return api
    scope = options.scope || input.ownerDocument || globalThis.document || null
    for (const [type, listener] of Object.entries(listeners))
      input.addEventListener(type, listener)
    scope?.addEventListener?.('visibilitychange', visibilityChange)
    animator = createScrollAnimator(input, { request, cancel })
    let frame = null
    const disconnect = observeContentGrowth(measure, () => {
      if (frame !== null) return
      frame = request(() => {
        frame = null
        followActualGrowth()
      })
    }, { ResizeObserver, isVisible: () => !disposed && !hiddenLayout() })
    disconnectGrowth = () => {
      disconnect()
      if (frame !== null) cancel(frame)
    }
    bound = true
    input.value = text
    if (!hiddenLayout()) actualHeight = input.scrollHeight
    publishText()
    if (!hiddenLayout()) input.scrollTop = scrollTop
    updateEdges()
    return api
  }

  function connect(nextController) {
    if (disposed) return api
    unsubscribe()
    unsubscribe = () => {}
    controller = nextController || null
    if (!controller) return api
    update(controller.state || {})
    if (typeof controller.subscribe === 'function') {
      const stop = controller.subscribe((state, event) => update(state, event))
      if (typeof stop === 'function') unsubscribe = stop
    }
    return api
  }

  function focusEditor() {
    if (hiddenLayout()) return false
    if (scope?.activeElement === input) rememberSelection()
    if (speechTailBase && selection.start === selection.end &&
        selection.end === speechTailBase.length)
      selection.start = selection.end = text.length
    return restoreEditorFocus(input, selection, { animating: animator?.active })
  }

  function selectAll() {
    if (!input) return false
    input.focus({ preventScroll: true })
    input.select()
    select({ target: input })
    return true
  }

  function speechRange() {
    const value = input?.value ?? text
    const start = input ? input.selectionStart : selection.start
    const end = input ? input.selectionEnd : selection.end
    const selected = start !== end
    const limit = selected ? end : value.length
    return { text: value.slice(start, limit), start, end: limit, selected }
  }

  function speechText() {
    return input ? speechRange().text : text
  }

  function scrollToTop() {
    if (hiddenLayout()) {
      following = false
      scrollTop = 0
      emitViewport()
      return
    }
    animator?.moveTo('top')
  }

  function scrollToBottom() {
    if (hiddenLayout()) {
      following = true
      emitViewport()
      return
    }
    animator?.moveTo('bottom')
  }

  function dispose() {
    disposed = true
    detach()
    unsubscribe()
    unsubscribe = () => {}
    controller = null
    input = null
    measure = null
  }

  const api = {
    bind,
    connect,
    dispose,
    focusEditor,
    scrollToBottom,
    scrollToTop,
    selectAll,
    speechText,
    speechRange,
    update,
    get edges() { return { ...edges } },
    get following() { return following },
    get selection() { return { ...selection } },
  }

  const initial = options.state || options.controller?.state || {}
  update(initial)
  if (options.input) bind(options)
  if (options.controller) connect(options.controller)
  return api
}

function bindWorkspaceEditor(options = {}) {
  const binding = createEditorBinding(options)
  if (!options.input) binding.bind(options)
  return binding
}

export { bindWorkspaceEditor, createEditorBinding }
