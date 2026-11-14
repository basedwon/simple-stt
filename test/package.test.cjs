// test/package.test.cjs

const { expect } = require('chai')
const { execFileSync } = require('node:child_process')
const { readFileSync, mkdtempSync, rmSync, existsSync } = require('node:fs')
const { createServer } = require('node:net')
const os = require('node:os')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json')))
const cli = path.join(root, manifest.bin['simple-stt'])

describe('installed Simple STT package', () => {
  it('exposes seven public entry points without starting a host', async () => {
    const entries = [
      ['simplestt', 'createSimpleStt'],
      ['simplestt/browser', 'createBrowserStt'],
      ['simplestt/editor', 'bindWorkspaceEditor'],
      ['simplestt/corrections', 'correctText'],
      ['simplestt/storage', 'createMemoryRepository'],
      ['simplestt/vue', 'useSimpleStt'],
    ]
    for (const [name, exported] of entries) {
      const module = await import(name)
      expect(module[exported], name).to.be.a('function')
    }
    expect(require('simplestt/host').createServiceHost).to.be.a('function')
  })

  it('initializes headless state without browser or network IO', () => {
    const program = [
      "for (const key of ['window', 'document', 'navigator', 'Worker',",
      "  'AudioContext', 'MediaRecorder']) {",
      '  Object.defineProperty(globalThis, key, {',
      '    configurable: true,',
      "    get() { throw Error('Unexpected browser access: ' + key) }",
      '  })',
      '}',
      "globalThis.fetch = () => { throw Error('Unexpected network') }",
      "const { createSimpleStt } = await import('simplestt')",
      "const { createMemoryRepository } = await import('simplestt/storage')",
      'const stt = await createSimpleStt({',
      '  storage: createMemoryRepository(), closeStorage: true',
      '})',
      "stt.edit('Ready without a browser or service')",
      "if (stt.state.text !== 'Ready without a browser or service')",
      "  throw Error('Draft was not retained')",
      'await stt.dispose()',
    ].join('\n')
    expect(() => execFileSync(process.execPath,
      ['--input-type=module', '-e', program],
      { cwd: root, encoding: 'utf8', timeout: 5000 },
    )).not.to.throw()
  })

  it('corrects selected words and preserves surrounding text', async () => {
    const { correctText } = await import('simplestt/corrections')
    const source = 'Use audio CPP.\nKeep this paragraph.'
    const result = correctText(source, {
      rules: [{ source: 'audio CPP', replacement: 'audio.cpp' }],
    })
    expect(result.original).to.equal(source)
    expect(result.text).to.equal('Use audio.cpp.\nKeep this paragraph.')
  })

  it('keeps independent drafts and releases their owners', async () => {
    const { createSimpleStt } = await import('simplestt')
    const { createMemoryRepository } = await import('simplestt/storage')
    const a = await createSimpleStt({
      storage: createMemoryRepository(), closeStorage: true,
    })
    const b = await createSimpleStt({
      storage: createMemoryRepository(), closeStorage: true,
    })
    try {
      a.edit('First workspace')
      b.edit('Second workspace')
      expect(a.state.text).to.equal('First workspace')
      expect(b.state.text).to.equal('Second workspace')
      await a.dispose()
      b.edit('Still independent')
      expect(b.state.text).to.equal('Still independent')
    } finally {
      await a.dispose()
      await b.dispose()
    }
  })

  it('corrects batches without modifying inputs or unmatched Unicode',
    async () => {
      const { createTextCorrector } =
        await import('simplestt/corrections')
      const input = ['🌿 audio CPP', 'Keep café unchanged']
      const rule = { source: 'audio CPP', replacement: 'audio.cpp' }
      const corrector = createTextCorrector({ rules: [rule] })
      const results = corrector.correctMany(input)
      expect(results.map(item => item.text))
        .to.deep.equal(['🌿 audio.cpp', 'Keep café unchanged'])
      expect(input).to.deep.equal(['🌿 audio CPP', 'Keep café unchanged'])
      expect(results[0].original).to.equal(input[0])
      expect(results[1].changed).to.equal(false)
    })

  it('persists sent History and its search settings through reopen',
    async () => {
      const { createSimpleStt } = await import('simplestt')
      const { createMemoryRepository } = await import('simplestt/storage')
      const storage = createMemoryRepository()
      const delivered = []
      let stt = await createSimpleStt({
        storage, deliver: async text => {
          delivered.push(text)
          return { ok: true }
        },
      })
      try {
        await stt.history.settingsReady
        expect(stt.history.settings).to.include({
          mode: 'hybrid', semanticWeight: 0.7, minSemanticScore: 0.9,
        })
        await stt.history.configure({
          mode: 'lexical', minSemanticScore: 0.895, fuzzy: false,
        })
        stt.edit('A user interface for local dictation.')
        await stt.save()
        expect((await stt.history.search('interface')).items).to.be.empty
        await stt.transfer({ all: true })
        await stt.save()
        expect(delivered).to.deep.equal([
          'A user interface for local dictation.',
        ])
        await stt.dispose()
        stt = await createSimpleStt({ storage })
        await stt.history.settingsReady
        expect(stt.history.settings).to.include({
          mode: 'lexical', minSemanticScore: 0.895, fuzzy: false,
        })
        const { items } = await stt.history.search('INTERFACE')
        expect(items).to.have.length(1)
        expect(items[0].text).to.equal(delivered[0])
        await stt.history.remove(items[0].id)
        expect((await stt.history.search('interface')).items).to.be.empty
      } finally {
        await stt.dispose()
        await storage.close()
      }
    })

  it('runs CLI help/version without starting a service', () => {
    const options = { cwd: root, encoding: 'utf8', timeout: 5000 }
    const help = execFileSync(process.execPath, [cli, '--help'], options)
    expect(help).to.include('start').and.to.include('status')
    const version = execFileSync(process.execPath,
      [cli, '--version'], options)
    expect(version.trim()).to.equal(manifest.version)
  })

  it('starts an isolated installed daemon with its managed model catalog',
    async function () {
      this.timeout(20000)
      const rootDir = mkdtempSync(path.join(os.tmpdir(), 'stt-package-'))
      const listener = createServer()
      await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
      const port = listener.address().port
      await new Promise(resolve => listener.close(resolve))
      const run = (action, ...args) => JSON.parse(execFileSync(
        process.execPath, [cli, action, '--root-dir', rootDir, '--json',
          ...args], { cwd: root, encoding: 'utf8', timeout: 10000 }))
      try {
        for (const file of ['install-sherpa.py', 'install-piper.py',
          'install-kokoro-server.cjs', 'kokoro-local.cjs']) {
          expect(existsSync(path.join(root, 'scripts', file)), file)
            .to.equal(true)
        }
        const ready = run('start', '--port', String(port), '--detach',
          '--no-web', '--grant', 'storage')
        expect(ready.ready).to.equal(true)
        expect(ready.operator.models.map(model => model.id))
          .to.include.members(['punct', 'piper', 'kokoro-server'])
        expect(ready.operator.models.every(model => !model.installed))
          .to.equal(true)
        expect(run('health').ready).to.equal(true)
        expect(run('stop').state).to.equal('stopped')
      } finally {
        try { run('stop') } catch {}
        rmSync(rootDir, { recursive: true, force: true })
      }
    })

  it('uses registry dependencies without install-time build hooks', () => {
    for (const version of Object.values(manifest.dependencies || {})) {
      expect(version).not.to.match(/^(?:file:|link:|workspace:)/)
    }
    for (const hook of [
      'preinstall', 'install', 'postinstall', 'prepare', 'build',
      'build:standalone', 'build:extension',
    ]) {
      expect(manifest.scripts?.[hook]).to.equal(undefined)
    }
  })
})
