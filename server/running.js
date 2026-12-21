// Tells whether a Workflow Deck is already answering on the port, so asking twice opens the same one.
const TIMEOUT_MS = 1500;

export async function findRunningDeck(port, { demo }) {
  const url = `http://127.0.0.1:${port}`;
  try {
    const response = await fetch(`${url}/api/session`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) return null;
    const body = await response.json();
    const isDeck = typeof body?.token === 'string' && typeof body?.version === 'string' && body?.source?.demo === demo;
    return isDeck ? url : null;
  } catch {
    // Nothing is listening, or it is some other program.
    return null;
  }
}
