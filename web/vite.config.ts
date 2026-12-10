import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const sdkPackage = JSON.parse(readFileSync(new URL('../sdk/package.json', import.meta.url), 'utf8')) as { version: string }
const localApiTarget = process.env.PRIORSEAL_LOCAL_API_URL?.trim() || 'http://127.0.0.1:3000'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [{ find: /^buffer$/, replacement: fileURLToPath(new URL('./src/shims/buffer.ts', import.meta.url)) }],
  },
  define: {
    __PRIORSEAL_SDK_VERSION__: JSON.stringify(sdkPackage.version),
  },
  server: {
    proxy: {
      '/health': localApiTarget,
      '/v1': localApiTarget,
      '/.well-known': localApiTarget,
    }
  }
})
