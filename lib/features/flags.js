// lib/features/flags.js

// Build/distribution membership is separate from device capabilities.
// Everything is local configuration; there is no feature-flag service.
const PROFILES = Object.freeze([
  'web', 'extension', 'desktop', 'portable-offline', 'portable-shell',
])

const FEATURE_FLAGS = {
  branding: {
    id: 'branding',
    description: 'Project identity and information',
    enabled: true,
    profiles: PROFILES,
    children: {
      about: {
        id: 'branding.about',
        description: 'Open shared About from the entire brand area',
        enabled: true,
        profiles: PROFILES,
        children: {
          links: {
            id: 'branding.about.links',
            description: 'Project and author links on About',
            enabled: true, profiles: PROFILES,
            children: {
              website: {
                id: 'branding.about.links.website',
                description: 'Public project website',
                enabled: true, profiles: PROFILES,
              },
              source: {
                id: 'branding.about.links.source',
                description: 'Simple STT source repository link',
                enabled: true, profiles: PROFILES,
              },
              developer: {
                id: 'branding.about.links.developer',
                description: 'Developer GitHub profile link',
                enabled: true, profiles: PROFILES,
              },
            },
          },
          contact: {
            id: 'branding.about.contact',
            description: 'Contact FAB and email draft form',
            enabled: true, profiles: PROFILES,
          },
          distributions: {
            id: 'branding.about.distributions',
            description: 'Platform-specific release and install destinations',
            enabled: true, profiles: PROFILES,
            children: {
              desktop: {
                id: 'branding.about.distributions.desktop',
                description: 'Native desktop downloads',
                enabled: false, profiles: PROFILES,
                children: {
                  windows: {
                    id: 'branding.about.distributions.desktop.windows',
                    description: 'Windows installer download',
                    enabled: true, profiles: PROFILES,
                  },
                  macos: {
                    id: 'branding.about.distributions.desktop.macos',
                    description: 'Signed and notarized macOS download',
                    enabled: true, profiles: PROFILES,
                  },
                  linux: {
                    id: 'branding.about.distributions.desktop.linux',
                    description: 'Linux package download',
                    enabled: true, profiles: PROFILES,
                  },
                },
              },
              web: {
                id: 'branding.about.distributions.web',
                description: 'Browser and portable app destinations',
                enabled: true, profiles: PROFILES,
                children: {
                  pwa: {
                    id: 'branding.about.distributions.web.pwa',
                    description: 'Web app and installable PWA',
                    enabled: true, profiles: PROFILES,
                  },
                  extension: {
                    id: 'branding.about.distributions.web.extension',
                    description: 'Chrome extension listing',
                    enabled: true, profiles: PROFILES,
                  },
                  portableOffline: {
                    id: 'branding.about.distributions.web.portableOffline',
                    description: 'Self-contained portable HTML download',
                    enabled: true, profiles: PROFILES,
                  },
                  portableShell: {
                    id: 'branding.about.distributions.web.portableShell',
                    description: 'Portable HTML with separately cached model',
                    enabled: false, profiles: PROFILES,
                  },
                },
              },
              mobile: {
                id: 'branding.about.distributions.mobile',
                description: 'Mobile install destinations',
                enabled: false, profiles: PROFILES,
                children: {
                  android: {
                    id: 'branding.about.distributions.mobile.android',
                    description: 'Android app download or store listing',
                    enabled: true, profiles: PROFILES,
                  },
                  ios: {
                    id: 'branding.about.distributions.mobile.ios',
                    description: 'iOS App Store listing',
                    enabled: true, profiles: PROFILES,
                  },
                },
              },
            },
          },
        },
      },
      subtitle: {
        id: 'branding.subtitle',
        description: 'Show the brand tagline below the title',
        enabled: false,
        profiles: PROFILES,
      },
      promo: {
        id: 'branding.promo',
        description: 'Optional prominent project promotion',
        enabled: true,
        profiles: PROFILES,
        children: {
          github: {
            id: 'branding.promo.github',
            description: 'Optional GitHub toolbar icon (About has source link)',
            enabled: false,
            profiles: [
              'web', 'extension', 'portable-offline', 'portable-shell',
            ],
            requires: ['navigation.external'],
          },
        },
      },
    },
  },
  models: {
    id: 'models',
    description: 'Recognition providers included in each distribution',
    enabled: true,
    profiles: PROFILES,
    children: {
      whistle: {
        id: 'models.whistle',
        description: 'On-device Whistle recognition',
        enabled: true, profiles: PROFILES,
      },
      browser: {
        id: 'models.browser',
        description: 'Native browser SpeechRecognition, not a desktop bridge',
        enabled: true,
        profiles: ['web', 'extension', 'portable-offline', 'portable-shell'],
        requires: ['speech.browser'],
      },
      local: {
        id: 'models.local',
        description: 'Explicitly configured local transcription service',
        enabled: true, profiles: PROFILES,
        requires: ['network.fetch'],
      },
      remote: {
        id: 'models.remote',
        description: 'Explicitly configured remote transcription service',
        enabled: true, profiles: PROFILES,
        requires: ['network.fetch'],
      },
    },
  },
  ui: {
    id: 'ui',
    description: 'Optional shared UI surfaces',
    enabled: true, profiles: PROFILES,
    children: {
      audioFile: {
        id: 'ui.audioFile',
        description: 'Transcribe audio files with capable providers',
        enabled: true, profiles: PROFILES,
      },
      history: {
        id: 'ui.history',
        description: 'History search and its shortcut',
        enabled: true, profiles: PROFILES,
      },
      localService: {
        id: 'ui.localService', enabled: true,
        description: 'Explicit local service connection and native sharing',
        profiles: ['web', 'extension', 'desktop', 'portable-shell'],
        requires: ['network.fetch'],
      },
      shortcuts: {
        id: 'ui.shortcuts',
        description: 'Footer keyboard-shortcut help and settings',
        enabled: true, profiles: PROFILES,
      },
    },
  },
}

const MODEL_FLAGS = Object.freeze({
  whistle: 'models.whistle',
  'web-speech': 'models.browser',
  'native-runner': 'models.local',
  'remote-api': 'models.remote',
  deepgram: 'models.remote',
  soniox: 'models.remote',
  sherpa: 'models.local',
})

function indexFlags(tree, parent = '', ancestors = [], index = new Map()) {
  for (const [name, flag] of Object.entries(tree)) {
    const id = parent ? parent + '.' + name : name
    if (!flag || flag.id !== id || typeof flag.enabled !== 'boolean' ||
        !Array.isArray(flag.profiles) ||
        flag.profiles.some(profile => !PROFILES.includes(profile)) ||
        flag.requires?.some(capability => typeof capability !== 'string')) {
      throw new Error('Invalid feature flag: ' + id)
    }
    index.set(id, [...ancestors, flag])
    if (flag.children) {
      indexFlags(flag.children, id, [...ancestors, flag], index)
    }
  }
  return index
}

const indexed = indexFlags(FEATURE_FLAGS)

function freezeFlags(tree) {
  for (const flag of Object.values(tree)) {
    if (flag.children) freezeFlags(flag.children)
    Object.freeze(flag.profiles)
    if (flag.requires) Object.freeze(flag.requires)
    Object.freeze(flag)
  }
  return Object.freeze(tree)
}

freezeFlags(FEATURE_FLAGS)

function capabilityEnabled(capabilities, path) {
  if (Object.hasOwn(capabilities, path))
    return capabilities[path] === true
  const value = path.split('.').reduce((node, key) => node?.[key],
    capabilities)
  return value === true
}

function runtimeCapabilities(scope = globalThis) {
  return {
    speech: {
      browser: Boolean(scope.SpeechRecognition ||
        scope.webkitSpeechRecognition),
    },
    network: { fetch: typeof scope.fetch === 'function' },
    navigation: { external: typeof scope.open === 'function' },
  }
}

function createFeatureContext({
  profile = 'web', capabilities = {}, overrides = {},
} = {}) {
  if (!PROFILES.includes(profile)) throw new Error(
    'Unknown distribution profile: ' + profile)
  for (const [id, value] of Object.entries(overrides)) {
    if (!indexed.has(id) || typeof value !== 'boolean')
      throw new Error('Invalid feature override: ' + id)
  }
  const selected = Object.freeze({ ...overrides })
  function chain(id) {
    const result = indexed.get(id)
    if (!result) throw new Error('Unknown feature flag: ' + id)
    return result
  }
  function enabled(id) {
    return chain(id).every(flag =>
      (selected[flag.id] ?? flag.enabled) === true &&
      flag.profiles.includes(profile))
  }
  function available(id) {
    return enabled(id) && chain(id).every(flag =>
      (flag.requires || []).every(requirement =>
        capabilityEnabled(capabilities, requirement)))
  }
  return Object.freeze({
    profile, capabilities, enabled, available,
  })
}

function modelIncluded(features, id) {
  return !MODEL_FLAGS[id] || features.enabled(MODEL_FLAGS[id])
}

function documentProfile(document) {
  const mode = document?.querySelector?.(
    'meta[name="simple-stt-distribution"]')?.content
  if (mode === 'offline') return 'portable-offline'
  if (mode === 'shell') return 'portable-shell'
  return 'web'
}

export {
  PROFILES, FEATURE_FLAGS, MODEL_FLAGS, createFeatureContext,
  runtimeCapabilities, modelIncluded, documentProfile,
}
