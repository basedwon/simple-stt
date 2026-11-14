#!/usr/bin/env python3
# scripts/install-silero.py

import base64
import hashlib
import json
import pathlib
import shutil
import sys
import tarfile
import tempfile
import urllib.request

PACKAGES = [
    ('https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.22.0.tgz',
     'Ud/+EBo6mhuaQWt/OjaOk0iNWjXqJoeeMFr6xQEERZdIZH2OWpGzuujz7lfuOBjUa6TEE/sc4nb7Da5dNL34fg=='),
    ('https://registry.npmjs.org/@ricky0123/vad-web/-/vad-web-0.0.31.tgz',
     'ePVq8TvB21sdHSxVMZOEIf9JVa7MAYpaIaNXeGgsPOiMCN8xbPCdF2LS5aYj7VRR3ZxzutedgV9ZplV65IA1Fg=='),
]
manifest = json.loads((pathlib.Path(__file__).resolve().parents[1] /
    'adapters/recognition/silero/manifest.json').read_text())

def valid(file, entry):
    return (file.is_file() and file.stat().st_size == entry['bytes'] and
            hashlib.sha256(file.read_bytes()).hexdigest() == entry['sha256'])

def install(root):
    target = root / manifest['revision']
    if all(valid(target / entry['name'], entry) for entry in manifest['files']):
        print('Silero V5 assets already verified.')
        return
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        directory = pathlib.Path(tmp)
        assets = directory / 'assets'
        assets.mkdir()
        for index, (url, digest) in enumerate(PACKAGES):
            archive = directory / f'{index}.tgz'
            with urllib.request.urlopen(url, timeout=60) as response:
                with archive.open('wb') as stream:
                    total = 0
                    while chunk := response.read(65536):
                        total += len(chunk)
                        if total > 40 * 1024 * 1024:
                            raise RuntimeError('Package exceeded 40 MiB limit')
                        stream.write(chunk)
            actual = base64.b64encode(hashlib.sha512(
                archive.read_bytes()).digest()).decode()
            if actual != digest:
                raise RuntimeError('Package integrity mismatch')
            with tarfile.open(archive) as package:
                for entry in manifest['files']:
                    name = entry['name']
                    if (index == 0) != name.startswith('ort'):
                        continue
                    source = package.extractfile('package/dist/' + name)
                    output = assets / name
                    with source, output.open('wb') as stream:
                        shutil.copyfileobj(source, stream)
                    if not valid(output, entry):
                        raise RuntimeError('Asset integrity mismatch: ' + name)
            archive.unlink()
        target.mkdir(exist_ok=True)
        for entry in manifest['files']:
            name = entry['name']
            (assets / name).replace(target / name)
    print('Installed and verified Silero V5 and ONNX Runtime Web:', target)

if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Usage: install-silero.py MODEL_DIRECTORY')
    install(pathlib.Path(sys.argv[1]))
