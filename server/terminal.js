// Opens a real terminal window in a project folder. The browser never sends a path or a command:
// the server picks the folder from what it already knows, and only two things can be launched.
import { spawn as nodeSpawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { win32 } from 'node:path';
import { NotFoundError } from './errors.js';
import { findScript } from './origin.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where a scheduled task works: the folder of the script it runs, or its own start folder. */
export function workflowFolder(workflow) {
  const action = workflow.actions.find((item) => item.command);
  if (!action) return '';
  const script = findScript(action);
  if (script && win32.isAbsolute(script)) return win32.dirname(script);
  return action.workdir.replace(/^"|"$/g, '');
}

export function terminalScript({ claude, resume, fork }) {
  if (!resume) return '';
  if (!UUID.test(resume)) throw new NotFoundError('Session not found', 'session_not_found');
  const cli = claude.replace(/'/g, "''");
  // A session still running elsewhere is copied, so two terminals never write to the same history.
  return `& '${cli}' --resume ${resume}${fork ? ' --fork-session' : ''}`;
}

export function createTerminal({ claude = null, spawn = nodeSpawn, platform = process.platform } = {}) {
  return {
    canResume: Boolean(claude),
    async open(folder, { resume = '', fork = false } = {}) {
      const info = folder ? await stat(folder).catch(() => null) : null;
      if (!info?.isDirectory()) throw new NotFoundError('That folder no longer exists', 'folder_missing');
      if (platform !== 'win32') throw new NotFoundError('Opening a terminal is supported on Windows only', 'terminal_windows_only');
      const script = terminalScript({ claude, resume: claude ? resume : '', fork });
      // Base64 keeps cmd from reading anything in the command.
      const run = script ? ['-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')] : [];
      const child = spawn('cmd.exe', ['/c', 'start', '""', 'powershell.exe', '-NoLogo', '-NoExit', ...run], {
        cwd: folder, stdio: 'ignore', detached: true, windowsHide: true, windowsVerbatimArguments: true,
      });
      child.on('error', () => {});
      child.unref();
    },
  };
}
