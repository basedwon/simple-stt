// adapters/platform/reader-timeline.js

function timeOffset({ portions, durations, position, current, seconds, length }) {
  const index = portions.findIndex(range => range.end > position)
  if (index < 0) return null
  const range = portions[index]
  const elapsed = current?.index === index && current.duration > 0
    ? current.player.currentTime : durations[index] *
      Math.max(0, (position - range.start) / (range.end - range.start))
  let time = durations.slice(0, index).reduce((a, b) => a + b, 0) +
    elapsed + seconds
  if (time <= 0) return 0
  for (let i = 0; i < portions.length; i++) {
    if (time < durations[i]) {
      const range = portions[i]
      const offset = range.start + Math.round(time / durations[i] *
        (range.end - range.start))
      return Math.min(range.end - 1, offset)
    }
    time -= durations[i]
  }
  return length
}

export { timeOffset }
