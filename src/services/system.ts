import { spawnSync } from 'child_process';
import { openSync, writeSync, closeSync } from 'fs';
import { createServer } from 'net';
import clipboard from 'clipboardy';

type RawStdin = NodeJS.ReadStream & { setRawMode?: (mode: boolean) => void };

/**
 * Temporarily suspends Ink's raw-mode and opens a file in the user's
 * preferred editor ($EDITOR / $VISUAL, fallback: nano).
 * Blocks until the editor process exits, then restores raw mode.
 */
function withRawModeDisabled(fn: () => void): void {
  const stdin = process.stdin as RawStdin;
  if (stdin.isTTY) stdin.setRawMode?.(false);
  process.stdout.write('\u001B[?25h'); // ensure cursor visible
  fn();
  if (stdin.isTTY) stdin.setRawMode?.(true);
}

export function openInEditor(filePath: string): void {
  const editor = process.env['EDITOR'] ?? process.env['VISUAL'] ?? 'nano';
  withRawModeDisabled(() => spawnSync(editor, [filePath], { stdio: 'inherit' }));
}

export function runInTerminal(cmd: string, args: string[]): void {
  withRawModeDisabled(() => spawnSync(cmd, args, { stdio: 'inherit' }));
}

/** Extracts the first copiable shell command (sudo apt… or sudo …) from an error message. */
export function extractCopyableCommand(msg: string): string | null {
  const lines = msg.split('\n').map(l => l.trim()).filter(Boolean);
  return (
    lines.find(l => l.startsWith('sudo apt')) ??
    lines.find(l => l.startsWith('sudo')) ??
    null
  );
}

export type ClipboardResult = 'ok' | 'failed';

export function copyToClipboard(text: string): ClipboardResult {
  // Try native clipboard tools (xclip, xsel, wl-copy, pbcopy…)
  try {
    clipboard.writeSync(text);
    return 'ok';
  } catch { /* fall through */ }

  // Fallback: OSC 52 directly on /dev/tty (bypasses Ink's stdout)
  try {
    const b64 = Buffer.from(text).toString('base64');
    const fd = openSync('/dev/tty', 'w');
    writeSync(fd, `\x1b]52;c;${b64}\x07`);
    closeSync(fd);
    return 'ok';
  } catch { /* fall through */ }

  return 'failed';
}

export type PortAvailability = 'available' | 'in_use' | 'permission_denied' | 'error';

/** Checks whether a TCP port can be bound on all interfaces, as Odoo does by default. */
export function checkPortAvailability(port: number): Promise<PortAvailability> {
  return new Promise(resolve => {
    const server = createServer();
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') resolve('in_use');
      else if (err.code === 'EACCES') resolve('permission_denied');
      else resolve('error');
    });
    server.once('listening', () => {
      server.close(() => resolve('available'));
    });
    server.listen(port, '0.0.0.0');
  });
}

/** Returns the first available port in [start, end], or null if none is free. */
export async function findFreePort(
  start: number,
  end: number,
  check: (port: number) => Promise<PortAvailability> = checkPortAvailability,
): Promise<number | null> {
  for (let port = start; port <= end; port++) {
    if ((await check(port)) === 'available') return port;
  }
  return null;
}
