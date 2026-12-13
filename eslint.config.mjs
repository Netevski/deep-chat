/**
 * ESLint (flat config). Цель — ловить no-undef и явные ошибки, а не стиль:
 * проект пишется без сборщика, поэтому правила максимально терпимые
 * (предупреждения CI не валят; ошибки — только no-undef/unreachable/dupe keys).
 */

const browserGlobals = {
  window: 'readonly', document: 'readonly', navigator: 'readonly',
  location: 'readonly', history: 'readonly', caches: 'readonly',
  localStorage: 'readonly', sessionStorage: 'readonly', indexedDB: 'readonly', IDBKeyRange: 'readonly',
  matchMedia: 'readonly', createImageBitmap: 'readonly',
  fetch: 'readonly', console: 'readonly',
  setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
  requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly',
  AbortController: 'readonly', AbortSignal: 'readonly', DOMException: 'readonly',
  URL: 'readonly', URLSearchParams: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly',
  ReadableStream: 'readonly', Response: 'readonly', Headers: 'readonly', Request: 'readonly',
  FormData: 'readonly', Blob: 'readonly', File: 'readonly', FileReader: 'readonly',
  Image: 'readonly', Audio: 'readonly', AudioContext: 'readonly', webkitAudioContext: 'readonly',
  WebSocket: 'readonly', Event: 'readonly', CustomEvent: 'readonly', InputEvent: 'readonly', KeyboardEvent: 'readonly', MouseEvent: 'readonly', TouchEvent: 'readonly',
  MutationObserver: 'readonly', ResizeObserver: 'readonly', IntersectionObserver: 'readonly', NodeFilter: 'readonly',
  getComputedStyle: 'readonly', CSS: 'readonly', crypto: 'readonly', structuredClone: 'readonly',
  queueMicrotask: 'readonly', performance: 'readonly',
  HTMLElement: 'readonly', Element: 'readonly', Node: 'readonly', SVGElement: 'readonly',
  alert: 'readonly', confirm: 'readonly', prompt: 'readonly',
  btoa: 'readonly', atob: 'readonly', onabort: 'writable',
};

const nodeGlobals = {
  process: 'readonly', console: 'readonly', Buffer: 'readonly', global: 'readonly',
  setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
  setImmediate: 'readonly', clearImmediate: 'readonly', queueMicrotask: 'readonly',
  __dirname: 'readonly', __filename: 'readonly', require: 'readonly', module: 'readonly', exports: 'readonly',
  fetch: 'readonly', URL: 'readonly', URLSearchParams: 'readonly',
  TextEncoder: 'readonly', TextDecoder: 'readonly', ReadableStream: 'readonly',
  Response: 'readonly', Headers: 'readonly', Request: 'readonly',
  AbortController: 'readonly', AbortSignal: 'readonly', DOMException: 'readonly',
  WebSocket: 'readonly', Event: 'readonly', CustomEvent: 'readonly',
  performance: 'readonly', crypto: 'readonly',
};

const rules = {
  'no-undef': 'error',
  'no-unreachable': 'error',
  'no-dupe-keys': 'error',
  'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
  'no-empty': ['warn', { allowEmptyCatch: true }],
  'no-constant-condition': 'warn',
  'no-regex-spaces': 'warn',
  'no-prototype-builtins': 'warn',
  'no-async-promise-executor': 'warn',
  'no-misleading-character-class': 'warn',
  'no-control-regex': 'warn',
  'valid-typeof': 'warn',
  'use-isnan': 'warn',
};

export default [
  { ignores: ['node_modules/**', '.tmp-*/**', '.tmp-*/**/**', 'screenshots/**', '.pnpm-store/**'] },

  {
    files: ['js/**/*.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: browserGlobals },
    rules,
  },
  {
    // классические (не module) скрипты предотрисовки — те же браузерные глобалы
    files: ['js/theme-boot.js', 'js/file-warn.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'script', globals: browserGlobals },
    rules,
  },
  {
    files: ['sw.js'],
    languageOptions: {
      ecmaVersion: 2022, sourceType: 'script',
      globals: { ...browserGlobals, self: 'readonly', caches: 'readonly', importScripts: 'readonly' },
    },
    rules,
  },
  {
    files: ['server.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals: nodeGlobals },
    rules,
  },
  {
    files: ['scripts/**/*.mjs', 'test/**/*.mjs', 'eslint.config.mjs'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: nodeGlobals },
    rules,
  },
  {
    files: ['proxy/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022, sourceType: 'module',
      globals: {
        fetch: 'readonly', Response: 'readonly', Headers: 'readonly', Request: 'readonly',
        URL: 'readonly', console: 'readonly', crypto: 'readonly',
      },
    },
    rules,
  },
];
