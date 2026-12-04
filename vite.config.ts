import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { BLUESKY_SERVICE, parseService } from './src/lib/service.ts'

// The app holds a Bluesky session in localStorage, so the production build
// only allows scripts from its own origin, and only lets the page talk to the
// services it uses: if a dependency were ever compromised, it would have
// nowhere of its own to send the login to.
const BLUESKY = [
  // Sign-in, and the accounts hosted there before they moved to *.host.bsky.network.
  'https://bsky.social',
  // The servers Bluesky-hosted accounts live on.
  'https://*.bsky.network',
  // Images (cdn.bsky.app) and video (video.bsky.app, video.cdn.bsky.app).
  'https://*.bsky.app',
].join(' ')

const csp = (service: string) => [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  // blob: shows the composer's thumbnails of images about to be uploaded.
  `img-src 'self' ${BLUESKY} data: blob:`,
  // hls.js plays video through MediaSource, which uses blob: URLs.
  `media-src ${BLUESKY} blob:`,
  // api.anthropic.com writes alt text, with the person's own key.
  // A build for a self-hosted server (SKYDECK_SERVICE) may also talk to that server.
  `connect-src ${BLUESKY}${service === BLUESKY_SERVICE ? '' : ` ${service}`} https://api.anthropic.com`,
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

function cspPlugin(service: string): Plugin {
  return {
    name: 'skydeck-csp',
    apply: 'build',
    transformIndexHtml: (html) =>
      html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp(service)}" />`,
      ),
  }
}

export default defineConfig(({ command, mode, isPreview }) => {
  // The server this copy signs in to: Bluesky unless SKYDECK_SERVICE names a self-hosted one,
  // from the environment or a .env.local file.
  const service = parseService(loadEnv(mode, '.', 'SKYDECK_').SKYDECK_SERVICE)
  return {
    // Built and previewed copies live under /skydeck/, as on GitHub Pages.
    base: command === 'build' || isPreview ? '/skydeck/' : '/',
    plugins: [react(), cspPlugin(service)],
    define: { __SKYDECK_SERVICE__: JSON.stringify(service) },
    server: { port: 5199, strictPort: true },
    // The browser tests in e2e/ run under Playwright, not here.
    test: { environment: 'node', include: ['src/**/*.test.ts'] },
  }
})
