<!-- docs/guides/audio-cpp-tts-windows.md -->

# Windows audio.cpp TTS with Piper and Simple STT

This recipe configures audio.cpp v0.9.3 with Piper Lessac medium for native CPU speech output on Windows. It pins the server, voice model and phonemizer downloads. Speech-recognition setup is covered separately in the [Windows Whisper guide](whisper-tiny-windows.md).

Use **64-bit Windows PowerShell**. The three downloads are the native CPU server, Piper Lessac medium, and eSpeak NG, which supplies the phonemes Piper needs. Download sizes are not RAM requirements.

| Component | Pinned download | Download size | Extracted/installed files |
| --- | --- | ---: | ---: |
| audio.cpp | v0.9.3 Windows x64 CPU portable | 30.41 MB / 29.00 MiB | 73.04 MB |
| Piper | `piper-en-us-lessac-medium-orig.gguf` | 62.66 MB / 59.76 MiB | 62.66 MB |
| eSpeak NG | 1.52.0 x64 MSI | 12.77 MB / 12.17 MiB | 24.50 MB |
| **Total** | **Three dependency downloads** | **105.84 MB / 100.93 MiB** | **160.20 MB** |

MB is decimal; MiB is binary. Retained ZIP/MSI downloads, Windows Installer caches and filesystem overhead require additional disk space. Download and disk sizes do not bound native inference RAM.

The recipe uses CPU inference with two threads and one resident model. It needs no Docker, Python, ONNX Runtime, FFmpeg, separate voice embeddings, or model conversion. Runtime memory and speed must be measured on the target machine.

## 1. Download and verify the files

The function reuses an existing download only if its SHA-256 matches. A mismatch stops that download step; do not execute a mismatched file.

```powershell
$ttsDir = Join-Path $env:LOCALAPPDATA 'SimpleSTT\audio-cpp\v0.9.3'
New-Item -ItemType Directory -Force -Path $ttsDir, "$ttsDir\models" `
  -ErrorAction Stop | Out-Null

function Get-CheckedFile {
  param([string]$Url, [string]$Path, [string]$Sha256)
  if (-not (Test-Path -LiteralPath $Path)) {
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Path `
      -ErrorAction Stop
  }
  $actualHash = (Get-FileHash -LiteralPath $Path `
    -Algorithm SHA256 -ErrorAction Stop).Hash
  if ($actualHash -ne $Sha256) {
    throw "Checksum mismatch: $Path"
  }
}

$serverBase = 'https://github.com/0xShug0/audio.cpp/releases/download/v0.9.3'
$serverFile = 'audio-v0.9.3-bin-windows-x64-cpu-portable.zip'
Get-CheckedFile "$serverBase/$serverFile" "$ttsDir\audio-cpp-cpu.zip" `
  'F5FA4662B7EC323DBE31D37E224E46159B064836A9005DA384551A5248771EEB'

$modelBase = 'https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve'
$modelRevision = 'dae47e44d47c340e5c292bc33e0137f1e9e2d835'
$modelFile = 'piper-en-us-lessac-medium-orig.gguf'
$modelUrl = "$modelBase/$modelRevision/Piper-TTS-GGUF/$modelFile"
Get-CheckedFile $modelUrl "$ttsDir\models\$modelFile" `
  'C579C0010E67CB4941179405AE4587923B0372638DF7B2987E758D7C97FE2E6F'

$espeakBase = 'https://github.com/espeak-ng/espeak-ng/releases/download'
Get-CheckedFile "$espeakBase/1.52.0/espeak-ng.msi" `
  "$ttsDir\espeak-ng-1.52.0.msi" `
  '7F673C709EA5DD579D3B5EBB98688CC575328A6AB7438D2BC405B88CEDAEAFB9'

Expand-Archive -LiteralPath "$ttsDir\audio-cpp-cpu.zip" `
  -DestinationPath "$ttsDir\server" -Force -ErrorAction Stop
```

## 2. Install the required phonemizer

The v0.9.3 CPU portable package does not include a static eSpeak engine and its data. If you already have a suitable x64 eSpeak NG installation, use its paths in step 3. Otherwise run its verified installer and complete the normal installation at the default location:

```powershell
$ttsDir = Join-Path $env:LOCALAPPDATA 'SimpleSTT\audio-cpp\v0.9.3'
$installArgs = '/i "' + "$ttsDir\espeak-ng-1.52.0.msi" + '" /norestart'
$install = Start-Process -FilePath 'msiexec.exe' `
  -ArgumentList $installArgs -Wait -PassThru -ErrorAction Stop
if ($install.ExitCode -notin 0, 3010) {
  throw "eSpeak installation failed: exit $($install.ExitCode)"
}
if ($install.ExitCode -eq 3010) {
  Write-Host 'The installer reported a pending Windows restart.'
}
```

The expected files are `C:\Program Files\eSpeak NG\libespeak-ng.dll` and the adjacent `espeak-ng-data` directory. The official 1.52.0 MSI retains a 1.51.0 display label; use the pinned release and checksum above to identify this package.

## 3. Save the server configuration

This block recreates its paths, so it also works in a newly opened PowerShell window. If eSpeak was installed elsewhere, change `$espeakDir` to that location.

```powershell
$ttsDir = Join-Path $env:LOCALAPPDATA 'SimpleSTT\audio-cpp\v0.9.3'
$espeakDir = Join-Path $env:ProgramFiles 'eSpeak NG'
$modelPath = "$ttsDir\models\piper-en-us-lessac-medium-orig.gguf"
$libraryPath = "$espeakDir\libespeak-ng.dll"
$dataPath = "$espeakDir\espeak-ng-data"

foreach ($path in @($modelPath, $libraryPath, "$dataPath\phontab")) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
    throw "Required file is missing: $path"
  }
}

$config = @{
  host = '127.0.0.1'
  port = 8080
  backend = 'cpu'
  threads = 2
  lazy_load = $true
  max_loaded_models = 1
  cors_origins = '*'
  models = @(
    @{
      id = 'piper'
      family = 'piper_tts'
      path = $modelPath
      task = 'tts'
      mode = 'offline'
      session_options = @{
        'piper_tts.espeak_library_path' = $libraryPath
        'piper_tts.espeak_data_path' = $dataPath
      }
    }
  )
}
$utf8 = [System.Text.UTF8Encoding]::new($false)
[System.IO.File]::WriteAllText(
  "$ttsDir\server.json",
  ($config | ConvertTo-Json -Depth 6),
  $utf8
)
```

`cors_origins` is necessary for a browser app on another port. This release accepts only `'*'` (allow browser origins) or `''` (disabled); a single-origin URL is rejected. Keep the server bound to `127.0.0.1` and stop it when finished. The enabled option permits any browser origin while the server runs; it is not authentication. The phonemizer data path must name the `espeak-ng-data` directory itself.

## 4. Start the server when needed

Use this complete block each time; it does not depend on variables from the installation session:

```powershell
$ttsDir = Join-Path $env:LOCALAPPDATA 'SimpleSTT\audio-cpp\v0.9.3'
$executables = @(
  Get-ChildItem -LiteralPath "$ttsDir\server" `
    -Recurse -File -Filter 'audiocpp_server.exe' -ErrorAction Stop
)
if ($executables.Count -ne 1) {
  throw "Expected one audiocpp_server.exe, found $($executables.Count)"
}
$exe = $executables[0]
& $exe.FullName --version
& $exe.FullName --config "$ttsDir\server.json" --no-ui `
  --log --log-file "$ttsDir\server.log"
```

Leave that window open while using Local TTS. The configuration uses the model ID `piper`; that is the ID Simple STT must send.

## 5. Verify HTTP, browser access, and actual speech

Open a second Windows PowerShell window. These checks make one short synthesis request after checking the service and browser preflight:

```powershell
$ttsDir = Join-Path $env:LOCALAPPDATA 'SimpleSTT\audio-cpp\v0.9.3'
$baseUrl = 'http://127.0.0.1:8080'
Invoke-RestMethod -Uri "$baseUrl/health" -TimeoutSec 5 -ErrorAction Stop
Invoke-RestMethod -Uri "$baseUrl/v1/models" -TimeoutSec 5 -ErrorAction Stop

curl.exe --fail --silent --show-error --include --max-time 10 `
  --request OPTIONS "$baseUrl/v1/audio/speech" `
  --header 'Origin: http://localhost:9980' `
  --header 'Access-Control-Request-Method: POST' `
  --header 'Access-Control-Request-Headers: content-type'
if ($LASTEXITCODE -ne 0) { throw 'CORS preflight failed' }

$request = @{
  model = 'piper'
  input = 'Hello. This speech was generated locally.'
  response_format = 'wav'
  speed = 1
}
$utf8 = [System.Text.UTF8Encoding]::new($false)
[System.IO.File]::WriteAllText(
  "$ttsDir\speech-request.json",
  ($request | ConvertTo-Json),
  $utf8
)

curl.exe --fail --silent --show-error --max-time 120 `
  "$baseUrl/v1/audio/speech" `
  --header 'Content-Type: application/json' `
  --header 'Origin: http://localhost:9980' `
  --data-binary "@$ttsDir\speech-request.json" `
  --dump-header "$ttsDir\speech-response.headers" `
  --output "$ttsDir\speech.wav"
if ($LASTEXITCODE -ne 0) {
  throw "Speech request failed. Read $ttsDir\server.log"
}

$bytes = [System.IO.File]::ReadAllBytes("$ttsDir\speech.wav")
if (
  $bytes.Length -le 44 -or
  [System.Text.Encoding]::ASCII.GetString($bytes, 0, 4) -ne 'RIFF' -or
  [System.Text.Encoding]::ASCII.GetString($bytes, 8, 4) -ne 'WAVE'
) {
  throw 'The response is not the expected WAV container'
}
Get-Content -LiteralPath "$ttsDir\speech-response.headers"
Get-Item -LiteralPath "$ttsDir\speech.wav"
```

The preflight should return HTTP 204 with `Access-Control-Allow-Origin: http://localhost:9980`, permitted POST, and allowed request headers. This server echoes the supplied origin instead of returning a literal `*`. For a differently hosted Simple STT page, substitute that page's origin in the probe.

The speech response should be `audio/wav` and pass the RIFF/WAVE check.
Use Simple STT for the audible playback check below; an external Windows
player or WAV file association is not required. A healthy `/health` response
alone does not load the lazy model or prove synthesis. If a check fails,
inspect `server.log` before changing the Simple STT settings.

## 6. Connect Simple STT

Open **Settings → TTS**, select **Local**, and use:

| Setting | Value |
| --- | --- |
| Speech API URL | `http://127.0.0.1:8080/v1` |
| Local TTS model ID | `piper` |
| Model voice ID (optional) | Leave blank |
| Audio format | WAV · native servers |
| Speed | `1.0×` initially |

These settings save automatically; close Settings with X. Local Piper returns
a completed WAV for each request. Simple STT sends portions of at most
480 Unicode codepoints, starts the first playable portion, and generates one
next portion during playback. Active playback holds only current and next
audio, with one generation request in flight; the recent-audio cache below
has its own storage limit. Short passages remain a single request.
The app shows **Generating speech** or **Starting playback** with elapsed time
when it must wait. Preparation and visualization share a fixed centered slot
so changing phase does not move them sideways. Pause, Stop and five-word
navigation keep their existing controls. Stop cancels the client operation;
cancellation of already-running native server inference is not established.

Starting playback after one portion avoids waiting for a complete long passage, but actual first-audio latency, gaps and RAM use depend on the model and machine. If synthesis takes longer than playback, one-next prefetch cannot guarantee gapless output.

Select a short passage and use Read Aloud. This package has one voice; it does not use `alloy` or PocketTTS voice names. An empty `/v1/audio/voices` listing is not a failure for this model: that endpoint does not enumerate speaker tensors inside GGUF packages. The useful proof is actual synthesis followed by audible playback in Simple STT.

Browser TTS remains independently selectable. Local TTS sends only the selected text to the explicitly configured endpoint; there is no automatic provider fallback.

### Recent segment audio

On supported HTTP(S) app origins, Simple STT can reuse an exact portion and synthesis configuration from its recent audio cache. The defaults are one hour from generation, 32 MiB and 64 portions, with least-recently-used eviction. The browser may evict audio earlier.

Caching requires Cache Storage, SHA-256 and Web Locks. It is unavailable for direct file and extension origins in the current implementation; normal generation continues without it. Changed text or settings require a different cache entry.

The cache stores generated audio, while hashed keys avoid plaintext passage/endpoint metadata. It does not retain players or audio contexts and does not reduce the model's first-generation speed or RAM requirement. See [TTS settings](../tts.md#recent-audio-cache) for the complete lifecycle and privacy details.

## 7. Stop and reuse

Press **Ctrl+C** in the server's PowerShell window when finished. The files and configuration remain installed; next time repeat step 4 only. The guides do not install an always-running service.

## Native memory behavior

The server retains the loaded model/session and bounded graph caches across requests. Runtime memory includes model weights, compute tensors, graph buffers and scratch space; it is separate from download size. Smaller text portions do not guarantee a particular RAM reduction.

The recipe leaves `idle_unload_ms` at its server default of zero, which disables idle unloading. Setting it to a value such as `60000` can unload model/session resources after an idle interval, at the cost of reloading for the next request. It is not a limit on memory used during inference. See the pinned [server loading and memory settings](https://github.com/0xShug0/audio.cpp/blob/41c1f8ffa0d13a1b7e366e30ea5fe5ab8d169d48/app/server/README.md) before changing this tradeoff.

## Troubleshooting

- **Cannot load eSpeak / missing phonemes:** Check both configured eSpeak paths and the `phontab` file. A working server executable alone does not provide this dependency.
- **PowerShell synthesis works but the browser fails:** Check the CORS preflight and confirm `cors_origins` is `'*'`, with the endpoint still bound to loopback.
- **Model not found:** Confirm `/v1/models` includes the configured ID `piper`, and that the model filename and checksum match step 1.
- **Wrong voice:** Leave the voice field blank for this single-voice model. Other installed model families have different voice IDs.
- **MP3 rejected:** Use WAV for this native recipe; MP3 requires an optional encoder build.
- **No audible result despite a valid WAV:** Check the output device, media volume, and whether the Simple STT browser tab is muted.

## Pinned source references

- [audio.cpp v0.9.3 release and server checksum](https://github.com/0xShug0/audio.cpp/releases/tag/v0.9.3)
- [v0.9.3 server configuration](https://github.com/0xShug0/audio.cpp/blob/41c1f8ffa0d13a1b7e366e30ea5fe5ab8d169d48/app/server/README.md) and [API](https://github.com/0xShug0/audio.cpp/blob/41c1f8ffa0d13a1b7e366e30ea5fe5ab8d169d48/app/server/api.md)
- [Pinned Piper family and session options](https://github.com/0xShug0/audio.cpp/blob/41c1f8ffa0d13a1b7e366e30ea5fe5ab8d169d48/docs/models/piper_tts.md)
- [Official Piper GGUF publication, model size and checksum](https://huggingface.co/audio-cpp/audio.cpp-gguf/commit/dae47e44d47c340e5c292bc33e0137f1e9e2d835)
- [eSpeak NG 1.52.0 release](https://github.com/espeak-ng/espeak-ng/releases/tag/1.52.0) and [Microsoft installer checksum manifest](https://github.com/microsoft/winget-pkgs/blob/master/manifests/e/eSpeak-NG/eSpeak-NG/1.52.0/eSpeak-NG.eSpeak-NG.installer.yaml)
- [Pinned CORS validation](https://github.com/0xShug0/audio.cpp/blob/41c1f8ffa0d13a1b7e366e30ea5fe5ab8d169d48/app/server/main.cpp) and [eSpeak path handling](https://github.com/0xShug0/audio.cpp/blob/41c1f8ffa0d13a1b7e366e30ea5fe5ab8d169d48/src/framework/text/espeak_phonemizer.cpp)
