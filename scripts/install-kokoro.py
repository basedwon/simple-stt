#!/usr/bin/env python3
# scripts/install-kokoro.py

import base64
import hashlib
import json
import pathlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
MANIFEST = json.loads((HERE.parent /
    'adapters/platform/kokoro/manifest.json').read_text())
BASE = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/'
MISAKI = MANIFEST['phonemizer']
PACKAGE = ('https://registry.npmjs.org/misaki-js/-/misaki-js-' +
           MISAKI['version'] + '.tgz')

def download(url, output, limit):
    with urllib.request.urlopen(url, timeout=120) as response:
        with output.open('wb') as stream:
            count = 0
            while chunk := response.read(65536):
                count += len(chunk)
                if count > limit:
                    raise RuntimeError('Asset download exceeded expected size')
                stream.write(chunk)

def checked(file, entry):
    if not file.is_file() or file.stat().st_size != entry['bytes']:
        return False
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest() == entry['sha256']

def install(root):
    subprocess.run([sys.executable, str(HERE / 'install-silero.py'),
                    str(root.parent / 'simple-stt-silero')], check=True)
    def target(entry):
        return root / entry.get('revision', MANIFEST['revision']) / entry['name']

    missing = [entry for entry in MANIFEST['files']
               if not checked(target(entry), entry)]
    if not missing:
        print('Kokoro assets already verified.')
        return
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root) as temp:
        directory = pathlib.Path(temp)
        package_files = [entry for entry in missing if entry.get('packagePath')]
        if package_files:
            archive = directory / 'misaki-js.tgz'
            download(PACKAGE, archive, 16 * 1024 * 1024)
            actual = 'sha512-' + base64.b64encode(hashlib.sha512(
                archive.read_bytes()).digest()).decode()
            if actual != MISAKI['integrity']:
                raise RuntimeError('Misaki package integrity mismatch')
            with tarfile.open(archive) as package:
                for entry in package_files:
                    member = package.getmember('package/' + entry['packagePath'])
                    if not member.isfile() or member.size != entry['bytes']:
                        raise RuntimeError('Invalid Misaki package entry')
                    with package.extractfile(member) as source:
                        with (directory / entry['name']).open('wb') as stream:
                            shutil.copyfileobj(source, stream)
            archive.unlink()
        for entry in missing:
            name = entry['name']
            output = directory / name
            if not entry.get('packagePath'):
                prefix = ('onnx/' if name.endswith('.onnx') else
                          'voices/' if name.endswith('.bin') else '')
                download(BASE + MANIFEST['revision'] + '/' + prefix + name,
                         output, entry['bytes'])
            if not checked(output, entry):
                raise RuntimeError('Kokoro asset integrity mismatch: ' + name)
        for entry in missing:
            destination = target(entry)
            destination.parent.mkdir(exist_ok=True)
            (directory / entry['name']).replace(destination)
    print('Installed verified Kokoro browser assets:', root)

if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Usage: install-kokoro.py MODEL_DIRECTORY')
    install(pathlib.Path(sys.argv[1]))
