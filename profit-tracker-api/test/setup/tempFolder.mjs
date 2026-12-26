// Database tests each make a throwaway Postgres (about 50 MB) in the temp
// folder. Here every run gets one folder of its own that all of them land in,
// removed when the run ends. A run that was killed can't remove its folder, so
// the next run does.
//
// A run that leaves a Postgres process or its folder behind fails, so a leak is
// noticed the day it's added.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { leftoverPostgres } from './leaks.mjs';

const RUN_FOLDER = /^profittracker-run-(\d+)-[A-Za-z0-9]{6}$/;

// Windows can hold a file for a moment after Postgres stops, hence the retries.
function remove(folder, retries) {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: retries, retryDelay: 200 });
    return true;
  } catch {
    return false;
  }
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

export function sweepFinishedRuns(base) {
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    const match = entry.isDirectory() && RUN_FOLDER.exec(entry.name);
    if (match && !isRunning(Number(match[1]))) remove(join(base, entry.name), 1);
  }
}

export default function setup() {
  const base = tmpdir();
  const started = Date.now();
  sweepFinishedRuns(base);
  const folder = mkdtempSync(join(base, `profittracker-run-${process.pid}-`));
  const names = process.platform === 'win32' ? ['TEMP', 'TMP'] : ['TMPDIR'];
  const before = names.map((name) => [name, process.env[name]]);
  // Test workers inherit this, so os.tmpdir() in a test is the run's folder.
  for (const name of names) process.env[name] = folder;
  return () => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    const leaks = [];
    // Looking takes a second, so only when a test did start a Postgres.
    if (readdirSync(folder).some((name) => name.startsWith('profittracker-'))) {
      const left = leftoverPostgres(folder, started);
      if (left.length) leaks.push(`${left.length} Postgres process(es) still running: ${left.join(', ')}. Stop yours with stopPostgres() from test/setup/leaks.mjs.`);
      // They're this run's own and nothing else will stop them.
      for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch { /* just ended */ } }
    }
    if (!remove(folder, 10)) leaks.push(`its folder is still in use: ${folder}`);
    if (leaks.length) {
      console.error(`\nThis test run left something behind:\n- ${leaks.join('\n- ')}`);
      process.exitCode = 1;
    }
  };
}
