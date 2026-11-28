const MAX_EVENTS = 250;

/**
 * Maintains an append-only ring buffer of sanitized print & device notification events
 * ready for QQ bridges, external harnesses, or local pollers.
 */
export function createNotificationQueue() {
  const events = [];
  let sequence = 0;

  function push(type, payload = {}) {
    const entry = {
      id: ++sequence,
      type,
      createdAt: new Date().toISOString(),
      ...payload,
    };
    events.push(entry);
    if (events.length > MAX_EVENTS) events.shift();
    return entry;
  }

  function list(after = 0) {
    return events.filter((event) => event.id > after);
  }

  return { push, list };
}
