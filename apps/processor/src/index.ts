import { setDefaultResultOrder } from 'node:dns'
import { setDefaultAutoSelectFamily } from 'node:net'
import { serve } from '@hono/node-server'
import { loadEnv } from './env.ts'
import { loadModels } from './faces.ts'
import { buildServer } from './server.ts'

// The R2 key only works from the server's IPv4 address. Node falls over to IPv6 when IPv4 is slow to answer, and R2 then
// refused the photo (403 AccessDenied): always IPv4.
setDefaultResultOrder('ipv4first')
setDefaultAutoSelectFamily(false)

const env = loadEnv()
console.log(JSON.stringify({ level: 'info', msg: 'loading models', dir: env.modelsDir }))
await loadModels(env.modelsDir)
console.log(JSON.stringify({ level: 'info', msg: 'models loaded' }))

const app = buildServer(env)
serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.log(JSON.stringify({ level: 'info', msg: 'processor listening', port: info.port }))
})
