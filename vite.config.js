import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// The Content Security Policy for the built site: the browser refuses any script, style,
// connection or frame that isn't listed here, which blocks most injected-code attacks.
// It is added to index.html at build time because only then do we know the API's address.
function contentSecurityPolicy(apiUrl) {
  let api = ''
  try {
    api = apiUrl ? new URL(apiUrl).origin : ''
  } catch {
    throw new Error(`VITE_API_URL is not a valid address: ${apiUrl}`)
  }
  const gsi = 'https://accounts.google.com/gsi/'
  return [
    "default-src 'self'",
    `script-src 'self' ${gsi}client`,
    `style-src 'self' ${gsi}style`,
    "img-src 'self' data: blob: https://www.google.com https://*.gstatic.com https://*.googleusercontent.com",
    "media-src 'self' blob:",
    `connect-src 'self' ${api} ${gsi}`.replace(/ +/g, ' '),
    `frame-src ${gsi}`,
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ')
}

function cspPlugin(apiUrl) {
  return {
    name: 'launchpad-csp',
    apply: 'build', // the dev server needs inline scripts for hot reload
    transformIndexHtml: {
      order: 'post',
      handler: (html) =>
        html.replace(
          '<meta charset="UTF-8" />',
          `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(apiUrl)}" />`,
        ),
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  return {
    plugins: [react(), cspPlugin(process.env.VITE_API_URL ?? env.VITE_API_URL)],
    // Use relative paths so the built site works on any host,
    // including sub-folders like https://username.github.io/mystart/
    base: './',
    build: {
      // The voice-disguise worklet must stay a real file: inlined as a data: address,
      // the security policy above would have to allow scripts from data:, which is unsafe.
      assetsInlineLimit: (file) => (file.includes('worklet') ? false : undefined),
    },
    // Unit tests (npm test): run in a fake browser page.
    test: {
      environment: 'jsdom',
      setupFiles: './src/test/setup.js',
      // Tests always run with sign-in turned on, whatever is in .env.local.
      env: { VITE_API_URL: 'http://api.test', VITE_GOOGLE_CLIENT_ID: 'test-client-id' },
    },
  }
})
