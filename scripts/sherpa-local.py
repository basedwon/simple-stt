# scripts/sherpa-local.py

import argparse
import asyncio
import json
from http import HTTPStatus
import os
import pathlib
import sys
import time
import wave

import numpy as np
import sherpa_onnx
from websockets.asyncio.server import serve
from model_origins import permitted_origins

RATE = 16000


def load_model(root):
    punct = (root / "encoder.int8.onnx").is_file()
    encoder = "encoder.int8.onnx" if punct else "encoder-epoch-99-avg-1.int8.onnx"
    decoder = "decoder.onnx" if punct else "decoder-epoch-99-avg-1.int8.onnx"
    joiner = "joiner.int8.onnx" if punct else "joiner-epoch-99-avg-1.int8.onnx"
    return sherpa_onnx.OnlineRecognizer.from_transducer(
        tokens=str(root / "tokens.txt"),
        encoder=str(root / encoder),
        decoder=str(root / decoder),
        joiner=str(root / joiner),
        num_threads=2, sample_rate=RATE,
        enable_endpoint_detection=True,
        rule1_min_trailing_silence=1.5,
        rule2_min_trailing_silence=0.8,
        rule3_min_utterance_length=40,
    )


def decode(recognizer, stream):
    while recognizer.is_ready(stream):
        recognizer.decode_stream(stream)
    return recognizer.get_result(stream)


def end_input(recognizer, stream):
    stream.accept_waveform(RATE, np.zeros(int(RATE * 0.4), np.float32))
    stream.input_finished()
    return decode(recognizer, stream)


async def run_server(recognizer, port, origins, parent_pid=None,
                     origins_file=None):
    active = False

    async def handle(connection):
        nonlocal active
        if active:
            await connection.close(1013, "Local recognizer is busy")
            return
        active = True
        try:
            stream = recognizer.create_stream()
            segment = 0
            previous = ""
            async for message in connection:
                if message == "Done":
                    text = end_input(recognizer, stream)
                    await connection.send(json.dumps(
                        dict(segment=segment, text=text, is_final=True)))
                    await connection.send("Done!")
                    return
                if not isinstance(message, bytes) or len(message) % 4:
                    await connection.close(1003, "Expected float32 PCM")
                    return
                samples = np.frombuffer(message, dtype="<f4").copy()
                if not np.isfinite(samples).all():
                    await connection.close(1007, "Invalid audio")
                    return
                stream.accept_waveform(RATE, np.clip(samples, -1, 1))
                text = decode(recognizer, stream)
                final = recognizer.is_endpoint(stream)
                if final or text != previous:
                    await connection.send(json.dumps(
                        dict(segment=segment, text=text, is_final=final)))
                previous = text
                if final:
                    recognizer.reset(stream)
                    segment += 1
                    previous = ""
        finally:
            active = False

    async def admit(connection, request):
        supplied = request.headers.get_all("Origin")
        if len(supplied) != 1 or supplied[0] not in permitted_origins(origins, origins_file):
            print("Sherpa denied an unapproved browser origin; "
                  "add this app in the service terminal (C, then A).",
                  file=sys.stderr, flush=True)
            return connection.respond(HTTPStatus.FORBIDDEN,
                                      "Sherpa origin not permitted\n")

    # Never bind to all interfaces. A browser must supply an explicitly
    # allowed Origin; no arbitrary website may use this local recognizer.
    async with serve(handle, "127.0.0.1", port, origins=None if origins_file else origins,
                     process_request=admit, max_size=64000, max_queue=8,
                     compression=None):
        print(f"Sherpa ready at ws://127.0.0.1:{port}", flush=True)
        if parent_pid is None:
            await asyncio.Future()
        while os.getppid() == parent_pid:
            await asyncio.sleep(1)


def self_test(recognizer, file):
    with wave.open(str(file)) as source:
        assert (source.getnchannels(), source.getsampwidth(),
                source.getframerate()) == (1, 2, RATE)
        samples = np.frombuffer(source.readframes(source.getnframes()),
                                dtype="<i2").astype(np.float32) / 32768
    stream = recognizer.create_stream()
    start = time.perf_counter()
    for index in range(0, len(samples), 1600):
        stream.accept_waveform(RATE, samples[index:index + 1600])
        decode(recognizer, stream)
    text = end_input(recognizer, stream)
    elapsed = time.perf_counter() - start
    assert text.strip(), "Sherpa produced no transcript"
    print(json.dumps(dict(text=text, audio_seconds=len(samples) / RATE,
                          inference_seconds=round(elapsed, 3))))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", type=pathlib.Path, required=True)
    parser.add_argument("--port", type=int, default=6006)
    parser.add_argument("--origin", action="append", default=[])
    parser.add_argument("--origins-file", type=pathlib.Path)
    parser.add_argument("--parent-pid", type=int)
    parser.add_argument("--self-test", type=pathlib.Path)
    args = parser.parse_args()
    if not args.self_test and not (args.origin or args.origins_file):
        parser.error("Specify at least one exact permitted browser origin")
    recognizer = load_model(args.model)
    if args.self_test:
        self_test(recognizer, args.self_test)
    else:
        asyncio.run(run_server(recognizer, args.port, args.origin,
                               args.parent_pid, args.origins_file))
