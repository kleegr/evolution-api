import { createJid } from '@utils/createJid';

/**
 * Kleegr: who is tagged in the new words of an edited message. WhatsApp keeps a tag only
 * when the edit says again who it is; without that the others see a bare number. Our app
 * sends the words twice: plain (`text`), and with "@<number>" for each tag (`tagged`).
 * Nobody counts whose "@<number>" isn't in the words, and with nobody left the plain
 * words go out as before.
 */
export function kleegrEditTags(tagged?: { text?: unknown; mentioned?: unknown }): string[] {
  const text = typeof tagged?.text === 'string' ? tagged.text : '';
  if (!text.trim() || !Array.isArray(tagged?.mentioned)) return [];
  const who = tagged.mentioned
    .filter((m): m is string => typeof m === 'string' && /^\d{5,20}@(s\.whatsapp\.net|lid)$/.test(m))
    .filter((m) => new RegExp(`(^|\\D)@${m.split('@')[0]}(?!\\d)`).test(text));
  return [...new Set(who.map(createJid))].slice(0, 30);
}
