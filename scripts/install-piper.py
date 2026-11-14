# scripts/install-piper.py

import hashlib
import pathlib
import os
import subprocess
import runpy
import sys
import tarfile
import tempfile
import urllib.request

MODEL = 'vits-piper-en_US-ljspeech-medium'
SHA = '3dfb4b759d8be032a4903a9538d128b0fda2a06ab1de6cbc2d93a97e2dd83dba'
SIZE = 67169893
URL = ('https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/'
       + MODEL + '.tar.bz2')
REQUIRED = ['en_US-ljspeech-medium.onnx', 'tokens.txt', 'espeak-ng-data/phontab']

def digest(file):
    if not file.is_file():
        return None
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

def install(root):
    root.mkdir(parents=True, exist_ok=True)
    target = root / MODEL
    stamp = target / '.simple-stt-verified'
    if not (stamp.is_file() and stamp.read_text().strip() == SHA and
            all((target / name).is_file() for name in REQUIRED)):
        with tempfile.TemporaryDirectory(dir=root) as temporary:
            scratch = pathlib.Path(temporary)
            archive = scratch / 'model.tar.bz2'
            print('Downloading Piper LJSpeech medium', flush=True)
            with urllib.request.urlopen(URL, timeout=60) as response:
                with archive.open('wb') as output:
                    count = 0
                    while chunk := response.read(1024 * 1024):
                        count += len(chunk)
                        if count > SIZE:
                            raise RuntimeError('Piper download exceeded size')
                        output.write(chunk)
            if archive.stat().st_size != SIZE or digest(archive) != SHA:
                raise RuntimeError('Piper archive integrity mismatch')
            with tarfile.open(archive) as tar:
                members = tar.getmembers()
                if (sum(item.size for item in members) > 160 * 1024 * 1024
                        or len(members) > 10000):
                    raise RuntimeError('Piper archive exceeded extraction budget')
                for item in members:
                    name = pathlib.PurePosixPath(item.name)
                    if (not name.parts or name.parts[0] != MODEL or
                            '..' in name.parts or not (item.isfile() or item.isdir())):
                        raise RuntimeError('Invalid Piper archive member')
                tar.extractall(scratch, members=members, filter='data')
            folder = scratch / MODEL
            if not all((folder / item).is_file() for item in REQUIRED):
                raise RuntimeError('Piper model files missing')
            if target.exists():
                raise RuntimeError('Piper model directory exists without verified receipt')
            (folder / '.simple-stt-verified').write_text(SHA + '\n')
            folder.replace(target)
    install_runtime = runpy.run_path(str(pathlib.Path(__file__).with_name(
        'install-sherpa.py')))['install_runtime']
    install_runtime(root)
    runtime = root / 'runtime-v2.0.4'
    python = runtime / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    info = subprocess.check_output([str(python), '-c',
        'import sys,platform; print(str(sys.version_info.major)+str(sys.version_info.minor),platform.system(),platform.machine())'],
        text=True).strip()
    wheels = {
        '312 Linux x86_64': ('manylinux2014_x86_64.manylinux_2_17_x86_64',
             '1b2c95c6c98abb54e7388b8daa4bc41ab6e06fcad1e6f349342de07a87f780aa'),
        '312 Windows AMD64': ('win_amd64',
             '539277e3dec9fd665be6faf67cfe3eb6cedad54fbde50a108fa13ff25869d434'),
        '312 Darwin x86_64': ('macosx_10_14_x86_64',
             '1629891445250685dc415d21dd213642d9979485f870531357cf1389aee7b655'),
    }
    probe = [str(python), '-c',
        'from piper_phonemize import phonemize_espeak; from importlib.metadata import version; assert version("piper-phonemize") == "1.5.9"; assert phonemize_espeak("hello", "en-us")']
    if subprocess.run(probe, stdout=subprocess.DEVNULL,
                      stderr=subprocess.DEVNULL).returncode:
        if info not in wheels:
            raise RuntimeError('No pinned Piper phonemizer wheel for ' + info)
        tag, sha = wheels[info]
        wheel = 'piper_phonemize-1.5.9-cp312-cp312-' + tag + '.whl'
        url = ('https://github.com/csukuangfj/piper-phonemize/releases/'
               'download/v1.5.9/' + wheel + '#sha256=' + sha)
        subprocess.run([str(python), '-m', 'pip', 'install', '--no-cache-dir',
                        '--no-deps', url], check=True)
        subprocess.run(probe, check=True)
    (target / '.phonemizer-verified').write_text('piper-phonemize==1.5.9\n')
    print('Piper LJSpeech medium verified and installed', flush=True)

if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Usage: install-piper.py SHERPA_MODEL_ROOT')
    install(pathlib.Path(sys.argv[1]))
