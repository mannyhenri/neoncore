/**
 * A FREE TCP PORT — free on 127.0.0.1 AND on every address. On macOS a listen on 0.0.0.0 succeeds
 * while another program holds 127.0.0.1 on the same port (and the other way round), so checking one
 * address hands out a port an app then cannot take — and whatever already holds it answers instead.
 */
import net from 'net';

function canListen(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen({ port, host, exclusive: true }, () => s.close(() => resolve(true)));
  });
}

export async function portFree(port: number): Promise<boolean> {
  return (await canListen(port, '127.0.0.1')) && (await canListen(port, '0.0.0.0'));
}

/** The first free port from `start`, skipping `taken`; null when none in `span`. */
export async function firstFreePort(start: number, taken: ReadonlySet<number> = new Set(), span = 500): Promise<number | null> {
  for (let p = start; p < start + span; p++) if (!taken.has(p) && await portFree(p)) return p;
  return null;
}
