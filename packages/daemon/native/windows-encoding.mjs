// packages/daemon/native/windows-encoding.mjs

import { gzipSync } from 'node:zlib'

function encodedArguments(script) {
  const compressed = gzipSync(Buffer.from(script, 'utf8'), { level: 9 }).toString('base64')
  const bootstrap = `$b=[Convert]::FromBase64String('${compressed}');` +
    '$m=[IO.MemoryStream]::new($b);' +
    '$g=[IO.Compression.GZipStream]::new($m,' +
    '[IO.Compression.CompressionMode]::Decompress);' +
    '$r=[IO.StreamReader]::new($g,[Text.Encoding]::UTF8);' +
    '$s=$r.ReadToEnd();$r.Dispose();. ([scriptblock]::Create($s))'
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-Sta',
    '-EncodedCommand',
    Buffer.from(bootstrap, 'utf16le').toString('base64'),
  ]
  if (args.join(' ').length >= 30000) {
    throw new Error('Windows worker bootstrap exceeds command-line limit')
  }
  return args
}

export { encodedArguments }
