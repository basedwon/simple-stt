// scripts/install-kokoro-server.cjs

const { spawnSync } = require('node:child_process')
const { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } =
  require('node:fs')
const path = require('node:path')
const version = '1.31.1'
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit',
    windowsHide: true })
  if (result.error || result.status !== 0)
    throw new Error('Kokoro installation failed')
}
function install(root) {
  if (!path.isAbsolute(root)) throw new Error('Use an absolute model directory')
  run(process.env.SIMPLE_STT_PYTHON ||
    (process.platform === 'win32' ? 'python' : 'python3'),
    [path.join(__dirname, 'install-kokoro.py'), root])
  const target = path.join(root, 'native-ort-' + version)
  const moduleDir = dir => path.join(dir, 'node_modules/onnxruntime-node')
  const valid = dir => {
    try { return require(path.join(moduleDir(dir), 'package.json')).version
      === version && require(moduleDir(dir)).listSupportedBackends()
        .some(item => item.name === 'cpu' && item.bundled) }
    catch { return false }
  }
  if (valid(target)) return console.log('Kokoro native runtime installed')
  if (existsSync(target)) throw new Error('Existing native runtime is incomplete')
  mkdirSync(root, { recursive: true })
  const stage = mkdtempSync(path.join(root, '.native-ort-'))
  try {
    const args = ['install', '--prefix', stage, '--ignore-scripts',
      '--no-audit', '--no-fund', '--save-exact', 'onnxruntime-node@' + version]
    if (process.platform === 'win32') run(process.execPath, [
      path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
      ...args,
    ])
    else run('npm', args)
    if (!valid(stage)) throw new Error('Native runtime verification failed')
    renameSync(stage, target)
  } finally { rmSync(stage, { recursive: true, force: true }) }
  console.log('Kokoro native runtime installed')
}
if (require.main === module) {
  try { install(process.argv[2]) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
module.exports = { install, version }
