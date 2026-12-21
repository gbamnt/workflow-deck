// Turns a Claude Code tool call into something a person can read: what kind of work it is and on what.

const MAX_TARGET = 80;
const SECRET = /(sk-[\w-]{8,}|AIza[\w-]{16,}|AQ\.[\w-]{16,}|gh[pousr]_\w{20,}|xox[abprs]-[\w-]{8,}|Bearer\s+\S+|(?:api[_-]?key|key|token|password|secret)=[^\s&]+)/gi;

export const redact = (text) => String(text ?? '').replace(SECRET, '•••');

const clip = (text) => {
  const clean = redact(text).replace(/\s+/g, ' ').trim();
  return clean.length > MAX_TARGET ? `${clean.slice(0, MAX_TARGET - 1)}…` : clean;
};

const baseName = (path) => String(path ?? '').split(/[\\/]/).pop();

const hostName = (url) => {
  try { return new URL(url).hostname; } catch { return ''; }
};

const KINDS = {
  reading: ['Read', 'NotebookRead', 'ReadMcpResourceTool'],
  writing: ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'],
  running: ['Bash', 'PowerShell', 'Monitor', 'BashOutput', 'KillShell'],
  searching: ['Glob', 'Grep', 'ToolSearch', 'LS'],
  web: ['WebFetch', 'WebSearch'],
  delegating: ['Agent', 'Task', 'SendMessage', 'Workflow'],
  asking: ['AskUserQuestion', 'ExitPlanMode'],
  planning: ['TodoWrite', 'TaskCreate', 'TaskUpdate', 'EnterPlanMode'],
};

const KIND_BY_TOOL = new Map(Object.entries(KINDS).flatMap(([kind, names]) => names.map((name) => [name, kind])));

function targetOf(name, input) {
  if (input.file_path || input.notebook_path) return baseName(input.file_path ?? input.notebook_path);
  if (name === 'WebFetch') return hostName(input.url);
  if (name === 'WebSearch' || name === 'ToolSearch') return input.query;
  if (name === 'Glob' || name === 'Grep') return input.pattern;
  if (name === 'Agent' || name === 'Task') return input.description ?? input.subagent_type;
  if (name === 'SendMessage') return input.to;
  // Shell commands can carry credentials, so only the human description is shown.
  return input.description;
}

export function describeTool(name, input = {}) {
  if (name.startsWith('mcp__')) {
    const [, server, ...rest] = name.split('__');
    const kind = server.startsWith('claude-in-chrome') ? 'web' : 'mcp';
    return { kind, target: clip(rest.join('__')), group: 'mcp', name: server };
  }
  if (name === 'Skill') {
    const skill = String(input.skill ?? 'skill');
    return { kind: 'skill', target: clip(skill), group: 'skill', name: skill };
  }
  return { kind: KIND_BY_TOOL.get(name) ?? 'working', target: clip(targetOf(name, input ?? {})), group: 'tool', name };
}
