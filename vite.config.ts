import { fileURLToPath, URL } from 'node:url'
import { writeFileSync, readFileSync } from 'node:fs'

import { defineConfig } from 'vite'
import type { ViteDevServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'
import { publicBanksApi } from './scripts/public-banks-api'
import { SILICONFLOW_PRICE_PAGES, siliconFlowModelPage } from './src/config/siliconFlowPricing'

function siliconFlowPricingApi() {
  return {
    name: 'siliconflow-pricing-api',
    configureServer(server: ViteDevServer) {
      server.middlewares.use('/api/siliconflow-pricing', async (req, res) => {
        const page = SILICONFLOW_PRICE_PAGES.find(({ route }) => req.url?.split('?')[0] === `/${route}`)
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        if (!page || req.method !== 'GET') {
          res.statusCode = page ? 405 : 404
          res.end()
          return
        }
        try {
          const upstream = await fetch(siliconFlowModelPage(page.id), {
            redirect: 'error', signal: AbortSignal.timeout(10000),
          })
          if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`)
          res.end(await upstream.text())
        } catch {
          res.statusCode = 502
          res.end('无法读取硅基流动官网价格。')
        }
      })
    },
  }
}

function llmConfigApi() {
  const CONFIG_PATH = fileURLToPath(new URL('./config/llm-config.json', import.meta.url))

  return {
    name: 'llm-config-api',
    configureServer(server: ViteDevServer) {
      server.middlewares.use('/api/llm-config', (req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        if (req.method === 'GET') {
          try {
            res.statusCode = 200
            res.end(JSON.stringify({
              content: readFileSync(CONFIG_PATH, 'utf-8'),
              location: CONFIG_PATH,
            }))
          } catch (error) {
            res.statusCode = 500
            res.end(JSON.stringify({ message: error instanceof Error ? error.message : String(error) }))
          }
          return
        }

        if (req.method !== 'PUT') {
          res.statusCode = 405
          res.end(JSON.stringify({ ok: false, message: 'Method not allowed' }))
          return
        }

        let body = ''
        req.on('data', (chunk: Buffer) => {
          body += chunk.toString('utf-8')
          if (body.length > 256 * 1024) req.destroy()
        })
        req.on('end', () => {
          try {
            JSON.parse(body)
            writeFileSync(CONFIG_PATH, `${body.trim()}\n`, 'utf-8')
            res.statusCode = 200
            res.end(JSON.stringify({ ok: true, location: CONFIG_PATH }))
          } catch (error) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, message: error instanceof Error ? error.message : String(error) }))
          }
        })
      })
    },
  }
}
/**
 * Vite 项目配置文件
 * @see https://vite.dev/config/
 */
export default defineConfig(({ mode }) => ({
  base: './',
  // Production builds use a sanitized public tree so local question banks and
  // their images never get copied into dist/. Development keeps using public/.
  publicDir: mode === 'production' ? '.tmp-build/public' : 'public',
  plugins: [
    vue(),
    vueDevTools(),
    llmConfigApi(),
    publicBanksApi(),
    siliconFlowPricingApi(),
  ],
  build: {
    // Mermaid 和 PDF.js 都是按需加载的独立 chunk；它们的解析器超过 Vite 默认 500 KB，
    // 提高提示阈值不会把这些资源合并进首屏，只是避免误导性的构建警告。
    chunkSizeWarningLimit: 1800,
  },
  server: {
    watch: {
      // src-tauri/target 下的构建产物会被 Cargo 反复写入/占用，
      // Vite 监听到这些文件会在 Windows 上触发 EBUSY 崩溃 dev server。
      ignored: ['**/src-tauri/target/**', '**/src-tauri/gen/**'],
    },
    // 移动端（Android）打包暂缓，以下 HMR host 特判仅用于安卓 WebView 场景，先注释掉。
    // Tauri 移动端会把 devUrl 的 host 换成局域网 IP（见 TAURI_DEV_HOST），
    // 但 @vite/client 默认仍用 localhost 建立 HMR websocket，安卓 WebView 连不上。
    // ...(process.env.TAURI_DEV_HOST
    //   ? { hmr: { protocol: 'ws', host: process.env.TAURI_DEV_HOST, port: 5173 } }
    //   : {}),
  },
  resolve: {
    alias: {
      // 设置 `@` 路径别名指向 src 目录，便于模块导入
      '@': fileURLToPath(new URL('./src', import.meta.url))
    },
  },
}))
