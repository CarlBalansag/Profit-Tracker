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

// BENCH_DEALS_DUE: what opening the Cashout page costs when the deal lists are
// due for a check. The site's answer is the list already saved in the database
// and no site is ever contacted, so this times our own work only.
let dealsDue = () => {}
if (process.env.BENCH_DEALS_DUE) {
  const path = require('node:path')
  const services = path.join(__dirname, '..', '..', 'profit-tracker-api', 'services')
  require(path.join(services, 'cashouts', 'crypto')).decryptKey = () => 'benchmark'
  const { ADAPTERS } = require(path.join(services, 'cashouts', 'registry'))
  let saved = null
  for (const adapter of Object.values(ADAPTERS)) {
    delete adapter.fetchReceivedItems
    adapter.fetchDeals = async () => {
      saved ??= require(path.join(services, '..', 'prisma')).cashoutConnection.findMany({ select: { provider: true, cached_deals: true } })
      const lists = (await saved).filter((row) => row.provider === adapter.id && Array.isArray(row.cached_deals)).map((row) => row.cached_deals)
      return structuredClone(lists.sort((a, b) => b.length - a.length)[0] || [])
    }
  }
  dealsDue = () => {
    const service = require(path.join(services, 'cashouts', 'service'))
    for (const entry of service.dealsCache.values()) entry.fetchedAt = 0
    service.syncBlockedUntil.clear()
  }
}

process.on('message', (message) => {
  if (message === 'deals-due') { dealsDue(); process.send('ok') }
  if (message === 'usage') {
    const cpu = process.cpuUsage()
    process.send({ cpuMs: (cpu.user + cpu.system) / 1000, queries, rssMb: process.memoryUsage().rss / 1048576 })
  }
  // A normal exit, so --cpu-prof writes its file.
  if (message === 'stop') process.exit(0)
})
