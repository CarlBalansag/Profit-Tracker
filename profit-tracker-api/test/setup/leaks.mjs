// Postgres processes a test run left behind. Nothing ever stops those: they
// hold memory and a port until the PC restarts.
import { execFile, execFileSync } from 'node:child_process';
import { readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const BIN = join(import.meta.dirname, '..', '..', 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin');

// Stops a Postgres and waits for all of its processes. embedded-postgres
// force-kills it on Windows, which can miss a helper process that is just
// starting; Postgres ending its own processes doesn't. Immediate: the data is
// about to be deleted, so nothing is written out first.
export async function stopPostgres(pg) {
  if (!pg?.process) return;
  // It already ended by itself: there's nothing to wait for.
  if (pg.process.exitCode !== null || pg.process.signalCode !== null) { pg.process = undefined; return; }
  if (process.platform !== 'win32') { await pg.stop(); return; }
  await promisify(execFile)(join(BIN, 'pg_ctl.exe'), ['stop', '-D', pg.options.databaseDir, '-m', 'immediate', '-w', '-t', '60']);
  pg.process = undefined; // so embedded-postgres doesn't stop it again on exit
}

// Process ids of what is still running from this run. `folder` is the run's
// temp folder, `since` when the run started.
export function leftoverPostgres(folder, since) {
  if (process.platform === 'win32') {
    // A helper's command line doesn't name its database, so look for this
    // checkout's Postgres, started during the run, whose parent is gone; and
    // for a main process whose database is in the run's folder. A stuck helper
    // can have no program path any more, so its command line counts too.
    const script = `$all = Get-CimInstance Win32_Process; $ids = @($all.ProcessId)
      $all | Where-Object { $_.Name -eq 'postgres.exe' -and $_.CreationDate -ge [DateTimeOffset]::FromUnixTimeMilliseconds(${Math.floor(since)}).LocalDateTime -and
        "$($_.ExecutablePath) $($_.CommandLine)".Replace('/', '\\').IndexOf($env:LEAK_BIN, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
        ($_.ParentProcessId -notin $ids -or "$($_.CommandLine)".Replace('/', '\\').Contains($env:LEAK_FOLDER)) } | ForEach-Object { $_.ProcessId }`;
    return execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', env: { ...process.env, LEAK_BIN: BIN, LEAK_FOLDER: folder } })
      .split(/\s+/).filter(Boolean).map(Number);
  }
  if (process.platform !== 'linux') return [];
  // Every Postgres process works inside its database folder.
  return readdirSync('/proc').filter((pid) => /^\d+$/.test(pid)).filter((pid) => {
    try { return readlinkSync(`/proc/${pid}/cwd`).startsWith(`${folder}/`); } catch { return false; }
  }).map(Number);
}
