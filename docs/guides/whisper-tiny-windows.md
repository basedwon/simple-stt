<!-- docs/guides/whisper-tiny-windows.md -->

# Windows: Whisper Tiny with Simple STT

This guide configures native CPU-only Whisper Tiny English on Windows with Simple STT. The model server runs in a foreground PowerShell process. Docker, Python and a WSL model service are not required.

The project [whisper.cpp](https://github.com/ggml-org/whisper.cpp) is maintained upstream. The compact Windows binary used here is a **third-party [OpenWhispr prebuilt release](https://github.com/sjoerdteunisse/whisper.cpp/releases/tag/v1.0.0)**, not an official ggml-org release. Review the source and checksum before executing a downloaded binary. You can instead build upstream source with CMake.

## 1. Download the Windows server and model

Open **Windows PowerShell** and run:

```powershell
$dir = "$env:LOCALAPPDATA\SimpleSTT\whisper"
New-Item -ItemType Directory -Force $dir | Out-Null
Invoke-WebRequest "https://github.com/sjoerdteunisse/whisper.cpp/releases/download/v1.0.0/whisper-server-win32-x64-cpu.zip" -OutFile "$dir\server.zip"
$modelRevision = "80da2d8bfee42b0e836fc3a9890373e5defc00a6"
Invoke-WebRequest "https://huggingface.co/ggerganov/whisper.cpp/resolve/$modelRevision/ggml-tiny.en.bin" -OutFile "$dir\ggml-tiny.en.bin"
Expand-Archive "$dir\server.zip" "$dir\server" -Force
```

The pinned ZIP contains `whisper-server-win32-x64-cpu.exe`, **not** `whisper-server.exe`. The pinned model file is 77,704,715 bytes (approximately 74 MiB).

## 2. Verify before execution

```powershell
Get-ChildItem "$dir\server" -Filter "whisper-server*.exe"
Get-Item "$dir\ggml-tiny.en.bin"
(Get-FileHash "$dir\server.zip" -Algorithm SHA256).Hash
(Get-FileHash "$dir\ggml-tiny.en.bin" -Algorithm SHA256).Hash
```

Expected SHA-256 for the third-party v1.0.0 CPU ZIP:

```text
446E9C96B0CEEE15361B962A549B789FD0A4136926FF6AE6D7EBAA63029BE9B1
```

Expected model SHA-256: `921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f`. If either checksum differs, verify the download against its pinned source before using it.

## 3. Run Whisper only when you need it

```powershell
$dir = "$env:LOCALAPPDATA\SimpleSTT\whisper"
$exe = "$dir\server\whisper-server-win32-x64-cpu.exe"
& $exe -m "$dir\ggml-tiny.en.bin" --host 127.0.0.1 --port 8000 --inference-path /v1/audio/transcriptions --no-gpu --threads 4
```

The ready line is `whisper server listening at http://127.0.0.1:8000`. Leave this window running while dictating. CPU logs such as `no GPU found` are expected. Some PowerShell pipelines flag native stderr diagnostics as `NativeCommandError` even when model loading succeeds; verify the listening line and HTTP response instead of treating that label alone as a failure.

## 4. Verify the Windows HTTP endpoint

Use a **second Windows PowerShell** window:

```powershell
curl.exe --max-time 5 http://127.0.0.1:8000/
```

An HTML response headed `Whisper.cpp Server` means HTTP is reachable. An older bundled root page may still display `/inference` even when the custom endpoint is active. Check the actual configured route if needed:

```powershell
curl.exe -X POST -F "model=tiny.en" http://127.0.0.1:8000/v1/audio/transcriptions
```

A JSON error saying `no 'file' field` is **expected** for this one-time route test, since it deliberately supplies no audio. A 404 would mean the path is wrong.

## 5. Connect Chrome Simple STT

Open your Simple STT app (development: `http://localhost:9980/`), choose **Settings → STT**, and set:

| Field | Value |
| --- | --- |
| Model | Local |
| Local API | **whisper.cpp · /v1/audio/transcriptions (WAV)** |
| Local URL | `http://127.0.0.1:8000/v1` |
| Model ID | `tiny.en` |

**Do not leave Local API on “OpenAI-compatible · original audio.”** That option sends Chrome's `speech.webm` unconverted, which this Windows native server rejects with `failed to read audio data as wav`. The explicit whisper.cpp mode converts the recording into mono 16 kHz PCM16 WAV **inside Chrome**; no FFmpeg or additional server changes are needed.

Click the microphone to **Start**, speak, and click **Stop**. The Local model transcribes **after** Stop, not word-by-word while you speak. The completed text enters the existing editable draft. For an existing recording, click the audio-file transcription icon next to Model; the same Local WAV conversion applies.

## Troubleshooting

- **No words after Stop:** Confirm the PowerShell server is running and that Local API is the **WAV** mode. Check the app's error and the server log rather than redownloading the model.
- **Weird line breaks or indentation:** Simple STT joins whisper.cpp's segment formatting into spaces; it does not rewrite old saved drafts.
- **Choppy or inaccurate words:** Tiny prioritizes low resource use. The upstream `base.en` model is an optional larger experiment, not a required part of this setup.
- **Browser page/WebSocket fails:** The Vite development server on `:9980` is separate from the Windows model server on `:8000`. Their connectivity failures have different causes.
- **Privacy:** Keep `--host 127.0.0.1`. The configured endpoint stays on this Windows machine.
- **Resources:** The model is about 74 MiB on disk but uses additional inference RAM. Stop it when you're done.

## 6. Stop and reuse

Press **Ctrl+C** in the PowerShell window that runs Whisper. This releases its process and model memory. Next time, only repeat step 3; you do not need to download either file again.

**References:** [whisper.cpp source and model sizes](https://github.com/ggml-org/whisper.cpp), [third-party release and checksum](https://github.com/sjoerdteunisse/whisper.cpp/releases/tag/v1.0.0), [Tiny English model](https://huggingface.co/ggerganov/whisper.cpp/blob/80da2d8bfee42b0e836fc3a9890373e5defc00a6/ggml-tiny.en.bin), and [Simple STT audio-file behavior](../audio-file-transcription.md).

This is a Simple STT guide, not an upstream endorsement of the third-party build.
