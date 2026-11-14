// adapters/platform/model-cache-ready.js

let ready
function setModelCacheReady(promise) { ready = promise }
async function waitForModelCache() { await ready }
export { setModelCacheReady, waitForModelCache }
