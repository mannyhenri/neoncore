/**
 * PROCESSES THAT OUTLIVE NEONCORE. A preview's app and a quick tunnel keep running while NeonCore
 * restarts, so testers keep their preview and its address. Two things make that possible:
 *   · their output goes to a FILE, not a pipe — a pipe closes with NeonCore, and the next line the
 *     process prints then kills it;
 *   · they are known by PID afterwards, and a pid is trusted only after checking what runs under it —
 *     the system hands a dead process's number to the next program.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';

export function pidAlive(pid: number): boolean {
  if (!pid || pid < 2) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** The command line of a process ('' when it is gone); with `group`, of every process in the group it leads. */
export function commandOf(pid: number, group = false): string {
  if (!pidAlive(pid) || process.platform === 'win32') return '';
  try { return execFileSync('ps', ['-o', 'command=', group ? '-g' : '-p', String(pid)], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; }
}

/** Is `pid` a quick tunnel NeonCore started for the gate on `port`? */
export function isQuickTunnelTo(pid: number, port: number): boolean {
  const cmd = commandOf(pid);
  return !!port && /cloudflared/.test(cmd) && new RegExp(`--url http://127\\.0\\.0\\.1:${port}(\\s|$)`).test(cmd);
}

/** Hand each new piece of a growing file to `onText`, from `from` on. Returns how to stop (reads what is left first). */
export function follow(file: string, onText: (s: string) => void, from = 0, everyMs = 250): () => void {
  let at = from;
  const read = () => {
    let fd: number | null = null;
    try {
      fd = fs.openSync(file, 'r');
      const size = fs.fstatSync(fd).size;
      if (size < at) at = 0;
      if (size > at) {
        const buf = Buffer.alloc(Math.min(size - at, 256 * 1024));
        const n = fs.readSync(fd, buf, 0, buf.length, size - buf.length);
        at = size;
        if (n > 0) onText(buf.subarray(0, n).toString());
      }
    } catch { /* not written yet, or gone */ } finally { if (fd !== null) try { fs.closeSync(fd); } catch { /* closed */ } }
  };
  const timer = setInterval(read, everyMs);
  timer.unref?.();
  return () => { clearInterval(timer); read(); };
}

export const sizeOf = (file: string): number => { try { return fs.statSync(file).size; } catch { return 0; } };
