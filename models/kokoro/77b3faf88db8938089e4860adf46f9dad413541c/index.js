// English G2P for Kokoro in JavaScript: a port of misaki (https://github.com/hexgrad/misaki) with no eSpeak.
// Text → normalize.js (times, ratios, addresses spelled out) → tokenizer.js (spaCy-compatible tokens) →
// tagger.js (part-of-speech tags) → g2p.js + lexicon.js (misaki lexicons and rules) → bart.js for
// out-of-vocabulary words → Kokoro phonemes. Data files (data/) are loaded per accent: 'us' (American, Kokoro
// voices a*) or 'gb' (British, voices b*).
import { createBart } from './bart.js';
import { createG2P, Lexicon } from './g2p.js';
import { normalize } from './normalize.js';
import { createTagger } from './tagger.js';
import { createTokenizer } from './tokenizer.js';

export { createBart, createG2P, createTagger, createTokenizer, Lexicon, normalize };

/**
 * @param {{json: (name: string) => Promise<any>, binary: (name: string) => Promise<ArrayBuffer>}} files — reads a
 *   data file by name as parsed JSON or as bytes
 * @returns {(accent: 'us'|'gb') => Promise<(text: string) => string>} loads an accent once; text → Kokoro phonemes
 */
export function createEnglishG2P({ json, binary }) {
  let shared = null;
  const accents = new Map();

  const loadShared = () => (shared ??= Promise.all([json('spacy-tokenizer.json'), json('tagger.json')])
    .then(([rules, model]) => ({ tokenize: createTokenizer(rules), tag: createTagger(model) })));

  return function load(accent) {
    if (accent !== 'us' && accent !== 'gb') return Promise.reject(new Error(`misaki-js: unknown accent ${accent}`));
    if (!accents.has(accent)) {
      accents.set(accent, Promise.all([
        loadShared(), json(`${accent}_gold.json`), json(`${accent}_silver.json`), json(`bart-${accent}.json`), binary(`bart-${accent}.bin`),
      ]).then(([{ tokenize, tag }, gold, silver, manifest, weights]) => {
        const g2p = createG2P({
          lexicon: new Lexicon({ gold, silver, british: accent === 'gb' }),
          fallback: createBart(manifest, new Float32Array(weights)),
        });
        return (text) => {
          const tokens = tokenize(normalize(text));
          const tags = tag(tokens.map((t) => t.text));
          return g2p(tokens.map((t, i) => ({ ...t, tag: tags[i] }))).phonemes;
        };
      }));
      accents.get(accent).catch(() => accents.delete(accent));
    }
    return accents.get(accent);
  };
}

/**
 * Data files served over HTTP (a CDN or your own server).
 * @param {string|URL} base — URL of the data directory, ending with '/'
 * @param {{fetch?: typeof fetch}} [options]
 */
export function fromUrl(base, { fetch: get = globalThis.fetch } = {}) {
  const root = new URL(base, globalThis.location?.href);
  const file = async (name) => {
    const res = await get(new URL(name, root));
    if (!res.ok) throw new Error(`misaki-js: HTTP ${res.status} for ${name}`);
    return res;
  };
  return createEnglishG2P({
    json: async (name) => (await file(name)).json(),
    binary: async (name) => (await file(name)).arrayBuffer(),
  });
}
