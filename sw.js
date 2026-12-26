// apps/web/client/assets/sw.js

// Only immutable shell resources are installed at boot. Optional neural assets
// are verified and retained on their first actual request, never prefetched.
const cacheName = 'simple-stt-shell-262d57952ce9578e'
const shellAssets = ["./","./manifest.webmanifest","./favicon.ico","./favicon-16x16.png","./favicon-32x32.png","./favicon-48x48.png","./apple-touch-icon.png","./icons/icon-192.png","./icons/icon-512.png","./assets/materialdesignicons-webfont-CSr8KVlo.eot","./assets/materialdesignicons-webfont-Dp5v-WZN.woff2","./assets/simple-stt-logo-v2-B1rLMBbu.png","./assets/materialdesignicons-webfont-PXm3-2wK.woff","./assets/materialdesignicons-webfont-B7mPwVP_.ttf","./assets/web-ycyVFaCa.css","./assets/web-b4WVAfmA.js","./assets/worker-DQNqUr-F.js","./assets/worker-CfrAxpEQ.js","./assets/worker-DfrH86BY.js","./assets/search-worker-Bjwpuljw.js","./og.png","./index.html"]
const neuralAssets = [{"name":"ort.wasm.min.mjs","bytes":48259,"sha256":"6ef726f355b791129f7ddf3f62e7877a16b9b777abe87004b8ab306e6b9cf265","contentType":"text/javascript; charset=utf-8","path":"models/silero/2623a2953f6ff3d2c1e61740c6cdb7168133479b/ort.wasm.min.mjs"},{"name":"ort-wasm-simd-threaded.mjs","bytes":20856,"sha256":"30dd851d9c00622940500f71ddd2ff8820c5cb65270816080175b958705385a8","contentType":"text/javascript; charset=utf-8","path":"models/silero/2623a2953f6ff3d2c1e61740c6cdb7168133479b/ort-wasm-simd-threaded.mjs"},{"name":"ort-wasm-simd-threaded.wasm","bytes":11210254,"sha256":"71aef04959c5c1b6de461b6538e2058e306610034a85aad2742d0c7fd4533fe4","contentType":"application/wasm","path":"models/silero/2623a2953f6ff3d2c1e61740c6cdb7168133479b/ort-wasm-simd-threaded.wasm"},{"name":"silero_vad_v5.onnx","bytes":2327524,"sha256":"2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f","contentType":"application/octet-stream","path":"models/silero/2623a2953f6ff3d2c1e61740c6cdb7168133479b/silero_vad_v5.onnx"},{"name":"af_bella.bin","bytes":522240,"sha256":"f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b","contentType":"application/octet-stream","path":"models/kokoro/1939ad2a8e416c0acfeecc08a694d14ef25f2231/af_bella.bin"},{"name":"af_heart.bin","bytes":522240,"sha256":"d583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b","contentType":"application/octet-stream","path":"models/kokoro/1939ad2a8e416c0acfeecc08a694d14ef25f2231/af_heart.bin"},{"name":"am_adam.bin","bytes":522240,"sha256":"162b035ed91cfc48b6046982184c645f72edcdd1b82843347f605d7bf7b15716","contentType":"application/octet-stream","path":"models/kokoro/1939ad2a8e416c0acfeecc08a694d14ef25f2231/am_adam.bin"},{"name":"bf_emma.bin","bytes":522240,"sha256":"669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73","contentType":"application/octet-stream","path":"models/kokoro/1939ad2a8e416c0acfeecc08a694d14ef25f2231/bf_emma.bin"},{"name":"model_quantized.onnx","bytes":92361116,"sha256":"fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478","contentType":"application/octet-stream","path":"models/kokoro/1939ad2a8e416c0acfeecc08a694d14ef25f2231/model_quantized.onnx"},{"name":"tokenizer.json","bytes":3497,"sha256":"77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34","contentType":"application/json","path":"models/kokoro/1939ad2a8e416c0acfeecc08a694d14ef25f2231/tokenizer.json"},{"name":"index.js","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"src/index.js","bytes":3011,"sha256":"5a44b65d13efc2c3d91f5ca10928e867e933a998099f46de7b348fc9b99f3d04","contentType":"text/javascript; charset=utf-8","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/index.js"},{"name":"bart.js","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"src/bart.js","bytes":7782,"sha256":"c1e94f9a839b5e1dd885218de4a63142baec45b250534a45dc6a67ad68dfe8cb","contentType":"text/javascript; charset=utf-8","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/bart.js"},{"name":"g2p.js","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"src/g2p.js","bytes":8633,"sha256":"f6014ab7d567b82958febbff19fdf9e4a10da69869dd23ad291b62e71c4ff4f2","contentType":"text/javascript; charset=utf-8","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/g2p.js"},{"name":"lexicon.js","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"src/lexicon.js","bytes":15694,"sha256":"be6a0986070d17cd47bb93e8793b304741487d3e62e7d1e84856fa26abca74b5","contentType":"text/javascript; charset=utf-8","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/lexicon.js"},{"name":"normalize.js","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"src/normalize.js","bytes":2580,"sha256":"a4f733f5f1d994a7d4d8c54daaa7a90751980285ebfd12a2ce8000cdebe2472a","contentType":"text/javascript; charset=utf-8","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/normalize.js"},{"name":"num2words-en.js","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"src/num2words-en.js","bytes":3262,"sha256":"be3ed14cddfd42cf0d144771cbadb501c0fd20ca0b4ebab00a6fcfc86a0451fe","contentType":"text/javascript; charset=utf-8","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/num2words-en.js"},{"name":"tagger.js","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"src/tagger.js","bytes":3752,"sha256":"53f93887d45898ace7350bdcf6732667b7919d4c0d7dd75bc8e4b798ad2c2031","contentType":"text/javascript; charset=utf-8","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/tagger.js"},{"name":"tokenizer.js","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"src/tokenizer.js","bytes":7598,"sha256":"362b606c92cf2d6915bc02d8df10fe46cad7c7cb4195c4304f700de20c55f1e0","contentType":"text/javascript; charset=utf-8","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/tokenizer.js"},{"name":"bart-gb.bin","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"data/bart-gb.bin","bytes":3006204,"sha256":"7034427ecff2e007a054320495c31dcd73be7b6dada638fa39dba01cffeddcbc","contentType":"application/octet-stream","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/bart-gb.bin"},{"name":"bart-us.bin","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"data/bart-us.bin","bytes":3006204,"sha256":"72114ec5a38b196b488b452ab2bb5d184ccf45b12b5582b996c723ce2e599e6c","contentType":"application/octet-stream","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/bart-us.bin"},{"name":"bart-gb.json","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"data/bart-gb.json","bytes":4699,"sha256":"3927284630557b6b232bc9cbe8aa01d113ff1ac149207af6b377651766a4af9d","contentType":"application/json","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/bart-gb.json"},{"name":"bart-us.json","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"data/bart-us.json","bytes":4710,"sha256":"4c5800b0ca77cf9d876b1b6a79a88c17a91217cafc9375cebb97d1f8ff6630ee","contentType":"application/json","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/bart-us.json"},{"name":"gb_gold.json","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"data/gb_gold.json","bytes":2838552,"sha256":"29e62f4b60261c88f7f3c2c7811ca3825978948090b72d2b27d565b729282f71","contentType":"application/json","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/gb_gold.json"},{"name":"gb_silver.json","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"data/gb_silver.json","bytes":3663898,"sha256":"48131e2d92ccc41655f4543e87e0f938e71463eb5a54be7f0693bb712ebb6bce","contentType":"application/json","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/gb_silver.json"},{"name":"us_gold.json","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"data/us_gold.json","bytes":3000469,"sha256":"dc414872a49a28ae6c141463d502fd945f3b2fde040484fdc47d00cc4612686f","contentType":"application/json","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/us_gold.json"},{"name":"us_silver.json","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"data/us_silver.json","bytes":3099517,"sha256":"de8f67be911bb6c659187b4a65fd966b6a30e56350e0f790d763210b053ac475","contentType":"application/json","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/us_silver.json"},{"name":"spacy-tokenizer.json","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"data/spacy-tokenizer.json","bytes":79986,"sha256":"2ed8a35dddb44f4916b3c53aea3410f993de2514a8948036914bb0c4dcbc0c9f","contentType":"application/json","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/spacy-tokenizer.json"},{"name":"tagger.json","revision":"77b3faf88db8938089e4860adf46f9dad413541c","packagePath":"data/tagger.json","bytes":9585015,"sha256":"5b5731f10f02da860d4d61e2d965450d6c6f619ce1d56190af85c2e301ecd310","contentType":"application/json","path":"models/kokoro/77b3faf88db8938089e4860adf46f9dad413541c/tagger.json"},{"name":"en_US-ljspeech-medium.onnx","bytes":63531507,"sha256":"8ceba58a4b540d4e7e7e24ad079cf0d92762a4fd334e059f12940787c6c37b3d","contentType":"application/octet-stream","path":"models/piper/8ceba58a4b540d4e7e7e24ad079cf0d92762a4fd/en_US-ljspeech-medium.onnx"},{"name":"tokens.txt","bytes":940,"sha256":"ef3a7e4a8d1af0c9d4dc45aaae1a6242ebe24a7ed6f3d025a49eb29682784c6d","contentType":"text/plain","path":"models/piper/8ceba58a4b540d4e7e7e24ad079cf0d92762a4fd/tokens.txt"}]
const neuralCache = 'simple-stt-neural-v1'
const scope = new URL('./', self.location.href)
const allowed = new Set(shellAssets.map(path => new URL(path, scope).href))
const models = new Map(neuralAssets.map(file =>
  [new URL(file.path, scope).href, file]))

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    await (await caches.open(cacheName)).addAll(shellAssets)
    await self.skipWaiting?.()
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names
      .filter(name => name.startsWith('simple-stt-shell-') && name !== cacheName)
      .slice(0, -1)
      .map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})

async function modelResponse(request, file) {
  const cache = await caches.open(neuralCache).catch(() => null)
  const existing = await cache?.match(request.url)
  if (existing?.headers.get('x-simple-stt-sha256') === file.sha256 &&
      existing.headers.get('content-length') === String(file.bytes))
    return existing
  const response = await fetch(request, { cache: 'no-store' })
  if (!response.ok) return response
  const bytes = await response.arrayBuffer()
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (bytes.byteLength !== file.bytes || [...hash]
      .map(n => n.toString(16).padStart(2, '0')).join('') !== file.sha256)
    return new Response('Model integrity check failed', { status: 502 })
  const verified = new Response(bytes, { headers: {
    'content-type': file.contentType, 'content-length': String(file.bytes),
    'x-simple-stt-sha256': file.sha256,
  } })
  await cache?.put(request.url, verified.clone()).catch(() => {})
  return verified
}

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET' || request.headers.has('authorization')) return
  if (models.has(request.url)) {
    event.respondWith(modelResponse(request, models.get(request.url)))
    return
  }
  const url = new URL(request.url)
  // A cached document points at its own revision of the hashed assets.
  // Online reloads must obtain the current document, not the old shell.
  // Keep the installed document as a coherent offline fallback; do not
  // overwrite it with a new revision before that revision is precached.
  if (request.mode === 'navigate' && url.origin === scope.origin &&
      [scope.pathname, scope.pathname + 'index.html'].includes(url.pathname)) {
    event.respondWith(fetch(request, { cache: 'no-store' }).catch(async () =>
      (await (await caches.open(cacheName)).match(scope.href)) ||
      new Response('Simple STT is unavailable offline', { status: 503 })))
    return
  }
  const versioned = /\.(?:woff2?|ttf|eot|ico|png)$/.test(url.pathname)
  if (versioned) url.search = ''
  const key = url.href
  const previousAsset = url.origin === scope.origin &&
    url.pathname.startsWith(scope.pathname + 'assets/') &&
    /-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2?|wasm)$/.test(url.pathname)
  if (!allowed.has(key) && !previousAsset) return
  event.respondWith(caches.open(cacheName).then(async cache => {
    const current = await cache.match(key)
    if (current) return current
    if (previousAsset) {
      const names = (await caches.keys()).filter(name =>
        name.startsWith('simple-stt-shell-') && name !== cacheName)
      for (const name of names.reverse()) {
        const response = await (await caches.open(name)).match(key)
        if (response) return response
      }
    }
    return fetch(request)
  }))
})
