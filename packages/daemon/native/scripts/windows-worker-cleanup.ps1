# packages/daemon/native/scripts/windows-worker-cleanup.ps1

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$workerPid = __WORKER_PID__
$workerStartedAt = '__WORKER_STARTED_AT__'
$terminateWorker = __TERMINATE_WORKER__
$exited = $false
$reason = 'identity-unavailable'
$process = $null

try {
  try {
    $process = [System.Diagnostics.Process]::GetProcessById($workerPid)
  } catch {
    if ($_.Exception.GetBaseException() -is [ArgumentException]) {
      $exited = $true
      $reason = 'absent'
    }
  }
  if ($null -ne $process) {
    # Pin one process handle before checking identity or terminating anything.
    $pinnedHandle = $process.Handle
    if ($pinnedHandle -eq [IntPtr]::Zero) { throw 'worker_unavailable' }
    $actual = $process.StartTime.ToFileTimeUtc().ToString(
      [System.Globalization.CultureInfo]::InvariantCulture)
    if ($actual -cne $workerStartedAt) {
      # PID reuse proves the original exited; never terminate its replacement.
      $exited = $true
      $reason = 'pid-reused'
    } else {
      $reason = 'already-exited'
      if ($terminateWorker -and -not $process.HasExited) {
        $reason = 'termination-failed'
        $process.Kill()
        $reason = 'terminated'
      }
      $exited = $process.WaitForExit(500)
      if (-not $exited) { $reason = 'wait-timeout' }
    }
  }
} catch {
  $exited = $false
  $failure = $_.Exception.GetBaseException()
  if ($failure -is [System.UnauthorizedAccessException] -or
      $failure.HResult -eq -2147024891 -or
      ($failure -is [ComponentModel.Win32Exception] -and
        $failure.NativeErrorCode -eq 5)) { $reason = 'access-denied' }
  # The process may exit between lookup and acquiring its handle.
  try {
    $check = [System.Diagnostics.Process]::GetProcessById($workerPid)
    try {
      if ($check.HasExited) {
        $exited = $true; $reason = 'already-exited'
      }
    } finally { $check.Dispose() }
  } catch {
    if ($_.Exception.GetBaseException() -is [ArgumentException]) {
      $exited = $true; $reason = 'absent'
    }
  }
} finally {
  if ($null -ne $process) { $process.Dispose() }
  $Error.Clear()
}

$receipt = @{
  type = 'worker-exit'; protocol = 2
  pid = $workerPid; startedAt = $workerStartedAt; exited = [bool]$exited
  reason = $reason
}
[Console]::Out.WriteLine(($receipt | ConvertTo-Json -Compress))
[Console]::Out.Flush()
