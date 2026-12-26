// Vitest reporter for the benchmark: per file, the time inside tests and the
// time around them (for the database files that is making the database).
import fs from 'node:fs'

export default class SetupReporter {
  onFinished(files = []) {
    const testMs = (task) => (task.type === 'suite'
      ? task.tasks.reduce((sum, t) => sum + testMs(t), 0)
      : task.result?.duration ?? 0)
    const count = (task, state) => (task.type === 'suite'
      ? task.tasks.reduce((sum, t) => sum + count(t, state), 0)
      : Number(!state || task.result?.state === state))
    const rows = files.map((file) => {
      const total = file.result?.duration ?? 0
      const inTests = file.tasks.reduce((sum, t) => sum + testMs(t), 0)
      return {
        file: file.name.replaceAll('\\', '/'),
        postgres: /embedded-postgres|testDatabase/i.test(fs.readFileSync(file.filepath, 'utf8')),
        totalMs: total,
        setupMs: Math.max(0, total - inTests),
        tests: file.tasks.reduce((sum, t) => sum + count(t), 0),
        passed: file.tasks.reduce((sum, t) => sum + count(t, 'pass'), 0),
        failed: file.result?.state === 'fail',
        error: file.result?.errors?.[0]?.message?.split('\n')[0],
      }
    })
    fs.writeFileSync(process.env.BENCH_TESTS_OUT, JSON.stringify(rows))
  }
}
