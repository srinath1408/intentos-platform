import path from 'node:path'
import { spreeDashboardPlugin } from '@spree/dashboard/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type PluginOption } from 'vite'

function intentOsAuthShellOverridePlugin(): PluginOption {
  const targetPath = path.resolve(__dirname, 'src/components/intent-os/intentos-auth-shell.tsx')
  return {
    name: 'intentos-auth-shell-override',
    enforce: 'pre',
    resolveId(source, importer) {
      if (
        importer &&
        importer.replace(/\\/g, '/').includes('@spree/dashboard/src/') &&
        source.endsWith('components/spree/auth-shell')
      ) {
        return targetPath
      }
      return null
    },
  }
}

export default defineConfig(({ mode }) => {
  // loadEnv, not process.env: Vite doesn't load .env files before evaluating
  // this config, and .env.local is where `spree` writes the proxy target.
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const proxyTarget = env.VITE_API_PROXY_TARGET || 'http://localhost:3000'

  return {
    // Sub-path mounting for the single-node topology (Rails serves the build
    // at /dashboard): build with VITE_BASE_PATH=/dashboard/ so asset URLs
    // resolve. Unset (dev, CDN root deploys) Vite defaults to '/'.
    base: process.env.VITE_BASE_PATH,
    // spreeDashboardPlugin bundles Tailwind, injects @source directives for
    // every Spree dashboard package, auto-discovers installed dashboard
    // plugins (package.json deps carrying the `spree.dashboard.plugin`
    // marker), serves the `virtual:spree-dashboard-plugins` module that
    // src/main.tsx imports to activate them, and composes the shell's and
    // every plugin's file routes into src/routeTree.gen.ts on each dev
    // start/build — commit that file; its diff shows what an upgrade added.
    plugins: [intentOsAuthShellOverridePlugin(), spreeDashboardPlugin(), react()],
    // Proxy /api to the Rails server so the SPA is same-origin with the API
    // in dev — keeps the refresh-token cookie working under SameSite=Lax
    // without HTTPS. /rails covers Active Storage's presigned URLs. Proxy
    // target, not VITE_SPREE_API_URL — that switches the SDK to absolute
    // cross-origin URLs and bypasses this proxy (see .env.example).
    server: {
      // Reachable from a phone on the same network (`vite --host`) or through
      // a tunnel: Vite otherwise rejects any request whose Host header it does
      // not recognise. Dev server only — this file is not used for builds.
      allowedHosts: ['.localhost', '.trycloudflare.com', '.ngrok-free.app'],
      proxy: {
        // Forward IntentOS admin queries to the local Express backend while preserving
        // Authorization and X-Spree-Store-Id, and injecting user_jwt mode server-side.
        '/api/v3/admin/intent-os': {
          target: 'http://localhost:4000',
          changeOrigin: true,
          headers: {
            'X-IntentOS-Auth-Mode': 'user_jwt',
          },
          rewrite: (path) => path.replace(/^\/api\/v3\/admin\/intent-os/, '/api/intent-os'),
        },
        // `secure: false`: the worktree's Rails URL is served by portless
        // behind a self-signed certificate, which Node refuses by default —
        // the proxy fails with "self-signed certificate in certificate
        // chain". Scoped to these two dev-only proxy routes rather than
        // disabling TLS verification for the whole process.
        '/api': { target: proxyTarget, changeOrigin: true, secure: false },
        '/rails': { target: proxyTarget, changeOrigin: true, secure: false },
      },
    },
  }
})
