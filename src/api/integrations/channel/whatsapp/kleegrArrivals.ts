/**
 * Kleegr: what WhatsApp has handed to a number since it connected. "Connected" alone doesn't say that
 * messages come in: WhatsApp keeps back what is behind something that wasn't answered, and the
 * connection stays open. After each sign-in it hands over what waited and then says that this was all
 * ("offline"); from then on every message counts. Only numbers and times, nothing of what's in them.
 */
export interface Arrivals {
  connectedAt: number;
  /** WhatsApp said that everything that waited has been handed over. */
  caughtUp: boolean;
  messages: number;
  lastMessageAt: number | null;
}

interface Stanzas {
  on(event: string, listener: () => void): unknown;
}

export function countArrivals(ws: Stanzas, now: () => number = Date.now): Arrivals {
  const arrivals: Arrivals = { connectedAt: now(), caughtUp: false, messages: 0, lastMessageAt: null };
  ws.on('CB:ib,,offline', () => {
    arrivals.caughtUp = true;
  });
  ws.on('CB:message', () => {
    arrivals.messages += 1;
    arrivals.lastMessageAt = now();
  });
  return arrivals;
}
