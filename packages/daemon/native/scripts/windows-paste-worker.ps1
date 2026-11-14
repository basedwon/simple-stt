# packages/daemon/native/scripts/windows-paste-worker.ps1

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$lineLimit = 23 * 1024 * 1024
$pasteLineLimit = 850000
$copyLimit = 16 * 1024 * 1024
$responseLimit = 32 * 1024 * 1024
$leaseMs = 5000
$lease = $null
$utf8 = [System.Text.UTF8Encoding]::new($false, $true)
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Write-Bridge {
  param([object]$Value)

  $json = $Value | ConvertTo-Json -Compress
  if ([System.Text.Encoding]::UTF8.GetByteCount($json) -gt $responseLimit) {
    $bridgeError = @{
      type = 'error'; protocol = 2; code = 'response_too_large'
      submitted = $false; deliveryUncertain = $false; deliveredChunks = 0
    }
    if ($Value.id -is [string]) { $bridgeError.id = $Value.id }
    $json = $bridgeError | ConvertTo-Json -Compress
  }
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

function Assert-Keys {
  param([object]$Request, [string[]]$Keys)

  $names = @($Request.PSObject.Properties.Name)
  if ($names.Count -ne $Keys.Count) { throw 'request_invalid' }
  foreach ($name in $names) {
    if ($Keys -cnotcontains $name) { throw 'request_invalid' }
  }
}

function Read-Text {
  param([object]$Encoded, [int]$Limit)

  if ($Encoded -isnot [string]) { throw 'request_invalid' }
  try {
    $bytes = [System.Convert]::FromBase64String($Encoded)
    if ([System.Convert]::ToBase64String($bytes) -cne $Encoded -or
      $bytes.Length -gt $Limit) { throw 'request_invalid' }
    $text = $utf8.GetString($bytes)
  } catch {
    throw 'request_invalid'
  }
  if ($text.IndexOf([char]0) -ge 0) { throw 'request_invalid' }
  return $text
}

function Read-ChunkText {
  param([object]$Chunks)

  if ($Chunks -isnot [array] -or
    $Chunks.Count -lt 1 -or $Chunks.Count -gt 500) {
    throw 'request_invalid'
  }
  $texts = [System.Collections.Generic.List[string]]::new()
  $total = 0
  foreach ($chunk in $Chunks) {
    $text = Read-Text $chunk 39996
    $total += $text.Length
    if ($text.Length -lt 1 -or $text.Length -gt 9999 -or
      $total -gt 200000) { throw 'request_invalid' }
    [void]$texts.Add($text)
  }
  if ([string]::IsNullOrWhiteSpace([string]::Join('', $texts))) {
    throw 'request_invalid'
  }
  return ,([string[]]$texts.ToArray())
}

# Attest the process before potentially slow native initialization.
$self = [System.Diagnostics.Process]::GetCurrentProcess()
$startedAt = $self.StartTime.ToFileTimeUtc().ToString(
  [System.Globalization.CultureInfo]::InvariantCulture)
$self.Dispose()
Write-Bridge @{
  type = 'worker-identity'; pid = [int]$PID; protocol = 2
  startedAt = $startedAt
}

Add-Type -AssemblyName System.Windows.Forms
$references = @(
  [System.Windows.Forms.SendKeys].Assembly.Location
  'System.dll'
)
$targetSource = @'
__WINDOWS_TARGET_SOURCE__
'@
Add-Type -TypeDefinition $targetSource -ReferencedAssemblies $references
Get-Command Set-Clipboard -ErrorAction Stop | Out-Null
Get-Command Get-Clipboard -ErrorAction Stop | Out-Null
__PASTE_SEQUENCE_SOURCE__
$targetSource = $null
Write-Bridge @{
  type = 'ready'; pid = [int]$PID; protocol = 2; startedAt = $startedAt
}

while (($line = [Console]::In.ReadLine()) -ne $null) {
  # Every attempt consumes the old lease, even malformed JSON or a failed read.
  $candidateLease = $lease
  $lease = $null
  $request = $null
  $progress = @{ Submitted = $false; DeliveredChunks = 0 }
  try {
    $lineBytes = [System.Text.Encoding]::UTF8.GetByteCount($line)
    if ($lineBytes -gt $lineLimit) { throw 'request_too_large' }
    $request = $line | ConvertFrom-Json -ErrorAction Stop
    if ($request -isnot [pscustomobject] -or
      $request.id -isnot [string] -or
      $request.id.Length -lt 1 -or $request.id.Length -gt 80 -or
      $request.operation -isnot [string]) { throw 'request_invalid' }

    if ($request.operation -ceq 'prepare-paste') {
      Assert-Keys $request @('id', 'operation')
      $lease = @{
        Id = [Guid]::NewGuid().ToString('N')
        Clock = [System.Diagnostics.Stopwatch]::StartNew()
      }
      # Transport readiness only; Factory snapshots at actual paste time.
      Write-Bridge @{
        type = 'response'; id = $request.id; ok = $true; protocol = 2
        lease = $lease.Id; expiresInMs = $leaseMs; readyForPaste = $true
      }
      continue
    }

    if ($request.operation -ceq 'paste') {
      $dispatchClock = [System.Diagnostics.Stopwatch]::StartNew()
      $progress.FirstDispatchMs = $null
      Assert-Keys $request @('id', 'operation', 'lease', 'holdMs', 'chunks')
      if ($lineBytes -gt $pasteLineLimit) { throw 'request_too_large' }
      if ($request.lease -isnot [string] -or
        $request.lease -cnotmatch '^[a-f0-9]{32}$' -or
        $null -eq $candidateLease -or
        $request.lease -cne $candidateLease.Id) { throw 'lease_invalid' }
      if ($candidateLease.Clock.ElapsedMilliseconds -ge $leaseMs) {
        throw 'lease_expired'
      }
      if (($request.holdMs -isnot [int] -and
        $request.holdMs -isnot [long]) -or
        $request.holdMs -lt 0 -or $request.holdMs -gt 500) {
        throw 'request_invalid'
      }
      $chunks = Read-ChunkText $request.chunks
      if ($candidateLease.Clock.ElapsedMilliseconds -ge $leaseMs) {
        throw 'lease_expired'
      }
      $candidateLease.Clock.Stop()
      $targetWindow = [SimpleSttPaste]::Capture()
      Invoke-SpeechPaste -Chunks $chunks -HoldMs $request.holdMs `
        -GetTarget {
          [SimpleSttPaste]::AssertTarget($targetWindow)
          return $candidateLease.Id
        } `
        -Copy { param($text) Set-Clipboard -Value $text } `
        -Paste {
          param($target)
          if ($target -cne $candidateLease.Id) { throw 'target_changed' }
          try {
            [SimpleSttPaste]::DispatchPaste($targetWindow)
          } catch {
            if ($_.Exception.GetBaseException().Message -ceq
              'input_unconfirmed') {
              $progress.Submitted = $true
            }
            throw
          }
          $progress.Submitted = $true
          $progress.DeliveredChunks++
          if ($null -eq $progress.FirstDispatchMs) {
            $progress.FirstDispatchMs = $dispatchClock.ElapsedMilliseconds
          }
        } `
        -Pause { param($ms) Start-Sleep -Milliseconds $ms }
      Write-Bridge @{
        type = 'response'; id = $request.id; ok = $true; protocol = 2
        pasted = $true; acknowledged = $true; chunkCount = $chunks.Count
        deliveredChunks = $progress.DeliveredChunks; holdMs = $request.holdMs
        firstDispatchMs = $progress.FirstDispatchMs
      }
      continue
    }

    if ($request.operation -ceq 'copy') {
      Assert-Keys $request @('id', 'operation', 'text')
      $text = Read-Text $request.text $copyLimit
      $progress.Submitted = $true
      Set-Clipboard -Value $text
      $confirmed = [string](Get-Clipboard -Raw)
      if ($confirmed -cne $text) { throw 'copy_unconfirmed' }
      Write-Bridge @{
        type = 'response'; id = $request.id; ok = $true; verified = $true
      }
      continue
    }

    if ($request.operation -ceq 'read') {
      Assert-Keys $request @('id', 'operation')
      $text = [string](Get-Clipboard -Raw)
      $bytes = $utf8.GetBytes($text)
      if ($bytes.Length -gt $copyLimit) { throw 'response_too_large' }
      Write-Bridge @{
        type = 'response'; id = $request.id; ok = $true
        text = [System.Convert]::ToBase64String($bytes)
      }
      continue
    }

    throw 'request_invalid'
  } catch {
    $lease = $null
    $allowedCodes = @(
      'access_denied', 'target_unavailable', 'target_changed'
      'clipboard_unavailable'
      'clipboard_changed', 'lease_invalid', 'lease_expired', 'input_blocked'
      'input_unconfirmed', 'request_invalid', 'request_too_large'
      'response_too_large', 'copy_unconfirmed'
    )
    $failureException = $_.Exception.GetBaseException()
    $code = $failureException.Message
    if ($failureException -is [System.UnauthorizedAccessException] -or
      $failureException.HResult -eq -2147024891) {
      $code = 'access_denied'
    }
    if ($allowedCodes -cnotcontains $code) {
      $code = 'request_failed'
      if ($null -ne $request -and $request.operation -ceq 'copy') {
        $code = 'copy_failed'
      }
    }
    $failure = @{
      type = 'error'; protocol = 2; code = $code
      submitted = [bool]$progress.Submitted
      deliveryUncertain = [bool]$progress.Submitted
      deliveredChunks = [int]$progress.DeliveredChunks
    }
    if ($null -ne $request -and $request.id -is [string] -and
      $request.id.Length -ge 1 -and $request.id.Length -le 80) {
      $failure.id = $request.id
    }
    Write-Bridge $failure
  } finally {
    # Release payload references while the initialized worker remains reusable.
    $candidateLease = $null
    $request = $null
    $line = $null
    $targetWindow = $null
    $text = $null
    $confirmed = $null
    $chunks = $null
    $bytes = $null
    $progress = $null
    $failureException = $null
    $Error.Clear()
  }
}
