// Loaded into the API (node -r) by the benchmark only. Two jobs:
// - BENCH_STARTUP=1: print how long the API took to be ready to listen, then exit;
// - otherwise: answer the benchmark's questions over IPC (CPU used, queries run).
const http = require('node:http')

if (process.env.BENCH_STARTUP) {
  http.Server.prototype.listen = function listen() {
    const cpu = process.cpuUsage()
    process.stdout.write(`\nBENCH ${JSON.stringify({
      ms: performance.now(), cpuMs: (cpu.user + cpu.system) / 1000,
      files: Object.keys(require.cache).length, rssMb: process.memoryUsage().rss / 1048576,
    })}\n`)
    process.exit(0)
  }
}

let queries = 0
if (process.env.BENCH_COUNT_QUERIES) {
  const Module = require('node:module')
  const load = Module._load
  let Counting = null
  Module._load = function patched(request, ...rest) {
    const loaded = load.call(this, request, ...rest)
    if (request !== '@prisma/client') return loaded
    Counting ??= class extends loaded.PrismaClient {
      constructor(options = {}) {
        super({ ...options, log: [{ emit: 'event', level: 'query' }] })
        this.$on('query', () => { queries += 1 })
      }
    }
    return new Proxy(loaded, { get: (target, key) => (key === 'PrismaClient' ? Counting : target[key]) })
  }
}

process.on('message', (message) => {
  if (message === 'usage') {
    const cpu = process.cpuUsage()
    process.send({ cpuMs: (cpu.user + cpu.system) / 1000, queries, rssMb: process.memoryUsage().rss / 1048576 })
  }
  // A normal exit, so --cpu-prof writes its file.
  if (message === 'stop') process.exit(0)
})
