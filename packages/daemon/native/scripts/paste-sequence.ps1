# packages/daemon/native/scripts/paste-sequence.ps1

function Invoke-SpeechPaste {
  param(
    [string[]]$Chunks,
    [scriptblock]$GetTarget,
    [scriptblock]$Copy,
    [scriptblock]$Paste,
    [scriptblock]$Pause,
    [ValidateRange(0, 500)][int]$HoldMs = 500
  )

  $target = & $GetTarget
  for ($index = 0; $index -lt $Chunks.Count; $index++) {
    # Same foreground window guard as Factory, not field/caret detection.
    if ($index -gt 0 -and (& $GetTarget) -cne $target) {
      throw 'target_changed'
    }
    try {
      & $Copy $Chunks[$index]
      # DispatchPaste checks the foreground window immediately before Ctrl+V.
      & $Paste $target
    } finally {
      # Keep this chunk on the clipboard even if the destination does not
      # consume it. Do not restore or clear the operator's clipboard.
      if ($HoldMs -gt 0) { & $Pause $HoldMs }
    }
  }
}
