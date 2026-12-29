// Runs one command the person approved. It has the person's own rights on this computer: nothing confines it.
import { spawn } from 'node:child_process';

const TIMEOUT_MS = 120_000;
const MAX_OUTPUT = 8000;

function shellFor(command) {
  if (process.platform !== 'win32') return ['sh', ['-c', command]];
  const setup = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue';";
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `${setup}\n${command}`]];
}

function killTree(child) {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
  else child.kill('SIGKILL');
}

/** Resolves with { code, output }; a failure to start or a timeout is told in the output. */
export function runCommand(command, cwd, { signal, timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const [file, args] = shellFor(command);
    const child = spawn(file, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let note = '';
    // The end of the output is what usually says what went wrong.
    const collect = (chunk) => { output = (output + chunk).slice(-MAX_OUTPUT); };
    child.stdout.setEncoding('utf8').on('data', collect);
    child.stderr.setEncoding('utf8').on('data', collect);
    const stop = (reason) => { note = reason; killTree(child); };
    const timer = setTimeout(() => stop('Stopped: time limit reached'), timeoutMs);
    const onAbort = () => stop('Stopped by the person');
    signal?.addEventListener('abort', onAbort, { once: true });
    const end = (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ code, output: [output.trim(), note].filter(Boolean).join('\n') });
    };
    child.on('error', (error) => { note = error.message; end(-1); });
    child.on('close', (code) => end(code ?? -1));
  });
}
