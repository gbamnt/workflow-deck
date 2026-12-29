// How an agent talks to another one. Every engine gets the same text and answers in the same way, so Claude,
// Codex and Gemini behave alike and none of them needs a tool (or a looser lock) to send a message.
export const MAX_MESSAGE_CHARS = 6000;
export const MAX_MESSAGES_PER_REPLY = 4;

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function buildNodePrompt({ node, nodes, from, text, token, asked = '' }) {
  const others = nodes.filter((item) => item.name !== node.name);
  const roster = others.map((item) => `- ${item.name}: ${item.role || item.agent || 'assistant'}`);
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
