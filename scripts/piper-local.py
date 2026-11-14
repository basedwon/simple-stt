# scripts/piper-local.py

import argparse
import io
import json
import os
import pathlib
import time
import wave
from http.server import BaseHTTPRequestHandler, HTTPServer

import numpy as np
import sherpa_onnx
from piper_phonemize import phonemize_espeak
from model_origins import permitted_origins

MODEL_ID = 'piper-ljspeech'

def load_model(root):
    config = sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(
            vits=sherpa_onnx.OfflineTtsVitsModelConfig(
                model=str(root / 'en_US-ljspeech-medium.onnx'),
                tokens=str(root / 'tokens.txt')),
            num_threads=2))
    if not config.validate():
        raise RuntimeError('Piper model configuration is invalid')
    return sherpa_onnx.OfflineTts(config)

def audio_bytes(tts, text, speed=1.0):
    generation = sherpa_onnx.GenerationConfig()
    generation.sid = 0
    generation.speed = speed
    generation.phoneme_codepoints = [
        [ord(char) for char in sentence]
        for sentence in phonemize_espeak(text, tts.lang or 'en-us')
    ]
    audio = tts.generate('', generation)
    pcm = np.asarray(audio.samples, dtype=np.float32)
    if not pcm.size or not np.isfinite(pcm).all():
        raise RuntimeError('Piper did not produce valid audio')
    pcm = (np.clip(pcm, -1, 1) * 32767).astype('<i2')
    result = io.BytesIO()
    with wave.open(result, 'wb') as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(audio.sample_rate)
        file.writeframes(pcm.tobytes())
    return result.getvalue(), pcm.size / audio.sample_rate

def serve(tts, port, origins, parent_pid=None, origins_file=None):
    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(10)

        def log_message(self, *_):
            # Do not log read-aloud text, requests, credentials or origin.
            pass

        def allowed(self):
            host = self.headers.get('Host', '').lower()
            if host not in {f'127.0.0.1:{self.server.server_port}',
                            f'localhost:{self.server.server_port}'}:
                return False
            supplied = self.headers.get_all('Origin', [])
            return not supplied or (len(supplied) == 1 and supplied[0] in permitted_origins(origins, origins_file))

        def respond(self, status, data=b'', mime='application/json'):
            self.send_response(status)
            self.send_header('Content-Type', mime)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            origin = self.headers.get('Origin')
            if origin in permitted_origins(origins, origins_file):
                self.send_header('Access-Control-Allow-Origin', origin)
                self.send_header('Vary', 'Origin')
                self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type')
                self.send_header('Access-Control-Allow-Private-Network', 'true')
            self.end_headers()
            if data:
                try:
                    self.wfile.write(data)
                except (BrokenPipeError, ConnectionResetError):
                    pass

        def do_OPTIONS(self):
            if self.path != '/v1/audio/speech' or not self.allowed():
                self.respond(403)
            else:
                self.respond(204)

        def do_POST(self):
            if not self.allowed():
                return self.respond(403)
            if self.path != '/v1/audio/speech':
                return self.respond(404)
            if self.headers.get_content_type() != 'application/json':
                return self.respond(415)
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 65536:
                    return self.respond(413)
                payload = json.loads(self.rfile.read(length))
                text = payload.get('input')
                speed = float(payload.get('speed', 1))
                if (not isinstance(text, str) or not text.strip()
                        or len(text) > 4096 or not 0.5 <= speed <= 2.0
                        or payload.get('model') != MODEL_ID
                        or payload.get('voice', '') not in ('', 'ljspeech')
                        or payload.get('response_format', 'wav') != 'wav'):
                    raise ValueError('Invalid Piper speech request')
            except (TypeError, ValueError, AttributeError):
                return self.respond(400, b'{"error":"Invalid Piper speech request"}')
            try:
                data, _ = audio_bytes(tts, text, speed)
            except Exception:
                return self.respond(500, b'{"error":"Piper synthesis failed"}')
            self.respond(200, data, 'audio/wav')

    with HTTPServer(('127.0.0.1', port), Handler) as server:
        server.timeout = 0.5
        print(f'Piper ready at http://127.0.0.1:{server.server_port}/v1',
              flush=True)
        while parent_pid is None or os.getppid() == parent_pid:
            server.handle_request()

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', type=pathlib.Path, required=True)
    parser.add_argument('--port', type=int, default=6007)
    parser.add_argument('--origin', action='append', default=[])
    parser.add_argument('--origins-file', type=pathlib.Path)
    parser.add_argument('--parent-pid', type=int)
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    if not args.self_test and not (args.origin or args.origins_file):
        parser.error('Specify at least one exact permitted browser origin')
    tts = load_model(args.model)
    if args.self_test:
        start = time.perf_counter()
        data, seconds = audio_bytes(tts, 'Hello Aaron. This is Simple STT.')
        print(json.dumps(dict(audio_seconds=seconds, bytes=len(data),
            inference_seconds=round(time.perf_counter() - start, 3))))
    else:
        serve(tts, args.port, args.origin, args.parent_pid, args.origins_file)
