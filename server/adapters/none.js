// Used where there is no supported task scheduler: the agents board still works on its own.
import { NotFoundError } from '../errors.js';

export function createEmptyAdapter() {
  const missing = async () => {
    throw new NotFoundError('Scheduled tasks are only available on Windows', 'scheduler_windows_only');
  };
  return {
    id: 'none',
    label: 'Agents only',
    demo: false,
    list: async () => [],
    run: missing,
    stop: missing,
    setEnabled: missing,
    setTrigger: missing,
    setAction: missing,
    close() {},
  };
}
