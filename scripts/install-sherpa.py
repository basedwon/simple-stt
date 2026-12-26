# scripts/install-sherpa.py

import argparse
import hashlib
import pathlib
import subprocess
import tarfile
import tempfile
import urllib.request
import venv

COMPACT = "zipformer-en-20m"
PUNCT = ("sherpa-onnx-x-asr-160ms-streaming-zipformer-transducer-zh-en-"
         "punct-int8-2026-06-05")
REVISION = "d42f2d9f7ca24806fb667456a18a9f1b60f70d16"
BASE = ("https://huggingface.co/csukuangfj/"
        "sherpa-onnx-streaming-zipformer-en-20M-2023-02-17/resolve/"
        + REVISION)
FILES = {
    "encoder-epoch-99-avg-1.int8.onnx":
        "3810755ce7c3ab26b42a8bcf39d191308fa27fb0f53358823ba46141d03b7eb3",
    "decoder-epoch-99-avg-1.int8.onnx":
        "21e2a2acd961b3ac72f55be2f10f1a285e1b0b0ba010d7c0b6eab141411b163c",
    "joiner-epoch-99-avg-1.int8.onnx":
        "e085d73b593cf9b0707f370dbd656d58327d3fe36d80d849202ef81df02cb01e",
    "tokens.txt":
        "49e3c2646595fd907228b3c6787069658f67b17377c60aeb8619c4551b2316fb",
}
PUNCT_FILES = {
    "encoder.int8.onnx":
        "68633dced8b8891be5b9309496cd939bbeba9188f1c1774957196f11a491aa25",
    "decoder.onnx":
        "a1cbc9eac2d5e3fb6617a218c67ad6daaa7f4e0fd225f08b2c22ab0413c8c257",
    "joiner.int8.onnx":
        "aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3",
    "tokens.txt":
        "b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c",
}


def digest(file):
    if not file.is_file():
        return ""
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def download(url, target, sha, budget):
    count = 0
    print("Downloading " + target.name, flush=True)
    with urllib.request.urlopen(url, timeout=30) as response:
        with target.open("xb") as output:
            while chunk := response.read(1024 * 1024):
                count += len(chunk)
                if count > budget:
                    raise ValueError("Download exceeded size budget")
                output.write(chunk)
    if digest(target) != sha:
        raise ValueError("Checksum mismatch: " + target.name)


def install(root, variant):
    root.mkdir(parents=True, exist_ok=True)
    folder = root / (COMPACT if variant == "compact" else PUNCT)
    files = FILES if variant == "compact" else PUNCT_FILES
    with tempfile.TemporaryDirectory(prefix=".sherpa-install-", dir=root) as tmp:
        scratch = pathlib.Path(tmp)
        if not all(digest(folder / name) == sha for name, sha in files.items()):
            if variant == "compact":
                folder.mkdir(exist_ok=True)
                for name, sha in files.items():
                    if digest(folder / name) != sha:
                        download(BASE + "/" + name, scratch / name, sha,
                                 64 * 1024 * 1024)
                        (scratch / name).replace(folder / name)
            else:
                archive = scratch / "model.tar.bz2"
                download("https://github.com/k2-fsa/sherpa-onnx/releases/"
                         "download/asr-models/" + PUNCT + ".tar.bz2", archive,
                         "8a6fca056e1a342546edd78be4d50274e2c01898e7b8ae8fc336f6410319c399",
                         140 * 1024 * 1024)
                with tarfile.open(archive) as tar:
                    members = [tar.getmember(PUNCT + "/" + name)
                               for name in files]
                    if any(not item.isfile() for item in members):
                        raise ValueError("Invalid model archive")
                    tar.extractall(scratch, members=members, filter="data")
                folder.mkdir(exist_ok=True)
                for name, sha in files.items():
                    source = scratch / PUNCT / name
                    if digest(source) != sha:
                        raise ValueError("Invalid extracted model: " + name)
                    source.replace(folder / name)
    install_runtime(root)
    print("Model verified and installed: " + variant, flush=True)


def install_runtime(root):
    root.mkdir(parents=True, exist_ok=True)
    runtime = root / "runtime-v2.0.4"
    python = runtime / ("Scripts/python.exe" if __import__("os").name == "nt"
                        else "bin/python")
    runtime.mkdir(exist_ok=True)
    pending = runtime / ".simple-stt-installing"
    pending.touch()
    quiet = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
    probe = [str(python), "-I", "-c", "import sherpa_onnx, numpy, websockets"]
    complete = python.is_file() and (runtime / "pyvenv.cfg").is_file()
    if not complete or subprocess.run(probe, **quiet).returncode:
        pip = [str(python), "-I", "-m", "pip", "--require-virtualenv"]
        if not complete or subprocess.run(
                pip + ["--version"], **quiet).returncode:
            venv.EnvBuilder(with_pip=True).create(runtime)
        subprocess.run(pip + ["install", "--no-cache-dir", "--force-reinstall",
                              "sherpa-onnx==2.0.4", "numpy==2.2.6",
                              "websockets==15.0.1"], check=True)
        subprocess.run(probe, check=True)
    pending.replace(runtime / ".simple-stt-verified")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=pathlib.Path, required=True)
    parser.add_argument("--variant", choices=["compact", "punct"], required=True)
    args = parser.parse_args()
    install(args.root, args.variant)
