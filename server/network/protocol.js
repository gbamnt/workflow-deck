// How an agent talks to another one. Every engine gets the same text and answers in the same way, so Claude,
// Codex and Gemini behave alike and none of them needs a tool (or a looser lock) to send a message.
export const MAX_MESSAGE_CHARS = 6000;
export const MAX_MESSAGES_PER_REPLY = 4;

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const MAX_COMMANDS_PER_REPLY = 3;
const MAX_COMMAND_CHARS = 4000;
// Characters that could make the command on screen differ from the one that runs.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/;

const commandHelp = (token) => [
  '',
  'You can run commands. Inside the working folder they run on their own, in a Linux bash shell (node, git, python3) that sees only that folder, with no internet and no Windows programs. Write one block per command:',
  `<<<WD-CMD ${token}>>>`,
  'the command',
  `<<<WD-END ${token}>>>`,
  `Only when something really needs the rest of the computer or the internet, use <<<WD-OUT ${token}>>> instead (${process.platform === 'win32' ? 'Windows PowerShell' : 'sh'}); the person is asked first.`,
  `At most ${MAX_COMMANDS_PER_REPLY} of each. The output comes back to you in a later turn, so never claim it ran before you see it.`,
];

export function buildNodePrompt({ node, nodes, from, text, token, asked = '', commands = false }) {
  const others = nodes.filter((item) => item.name !== node.name);
  const roster = others.map((item) => `- ${item.name}: ${(item.role || item.agent || 'assistant').slice(0, 200)}`);
  return [
    `You are "${node.name}", one agent in a team that works together through messages.`,
    ...(node.role ? [`Your job: ${node.role}`] : []),
    ...(roster.length ? [
      '',
      'The other agents:',
      ...roster,
      '',
      'To send one of them a message, write this block in your answer (one block per message):',
      `<<<WD-MSG ${token} to=NAME>>>`,
      'your message',
      `<<<WD-END ${token}>>>`,
      `Send at most ${MAX_MESSAGES_PER_REPLY}, only when you need the other agent. They cannot see your conversation, so put everything they need in the message.`,
      'Answers come back to you on their own. When there is nothing left to ask, write your answer without blocks. Never send a message only to thank or confirm.',
    ] : []),
    ...(commands ? commandHelp(token) : []),
    '',
    ...(asked ? [`Your answer (the text outside blocks, once you ask nothing else) goes back to ${asked}.`] : ['Your answer goes to the person in charge.']),
    '',
    `Message from ${from}:`,
    text.slice(0, MAX_MESSAGE_CHARS * 2),
  ].join('\n');
}

/** Splits a reply into the answer and the messages. Blocks without this round's token are plain text. */
export function parseReply(reply, token, names) {
  const messages = [];
  const unknown = [];
  const mark = escape(token);
  const pattern = new RegExp(`<<<WD-MSG ${mark} to=([^>\\n]+)>>>[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n?<<<WD-END ${mark}>>>`, 'g');
  const answer = String(reply ?? '').replace(pattern, (_all, rawName, body) => {
    const to = rawName.trim().replace(/^["']|["']$/g, '');
    const text = body.trim().slice(0, MAX_MESSAGE_CHARS);
    if (!names.includes(to)) unknown.push(to);
    else if (text && messages.length < MAX_MESSAGES_PER_REPLY) messages.push({ to, text });
    return '';
  });
  return { answer: answer.replace(/\n{3,}/g, '\n\n').trim(), messages, unknown };
}

/** Takes the command blocks out of a reply. A command with hidden characters is dropped, never shown altered. */
export function parseCommands(reply, token, tag = 'WD-CMD') {
  const commands = [];
  const mark = escape(token);
  const pattern = new RegExp(`<<<${tag} ${mark}>>>[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n?<<<WD-END ${mark}>>>`, 'g');
  const rest = String(reply ?? '').replace(pattern, (_all, body) => {
    const command = body.replace(/\r\n/g, '\n').trim();
    const ok = command && command.length <= MAX_COMMAND_CHARS && !HIDDEN.test(command);
    if (ok && commands.length < MAX_COMMANDS_PER_REPLY) commands.push(command);
    return '';
  });
  return { rest, commands };
}
