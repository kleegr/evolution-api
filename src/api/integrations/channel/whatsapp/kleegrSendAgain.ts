import { areJidsSameUser, proto } from 'baileys';

/**
 * Kleegr: what a device gets that couldn't read a message of ours and asks for it again. It is mostly
 * somebody's WhatsApp Web that was closed, or was linked just now. Baileys remembers for five minutes what
 * it sent; after that, or after a restart, it asks us.
 * - An edit and a delete for everyone go out under an id of their own, which has no row in the database.
 *   They were answered with an empty message, and that device kept the old one, or "Waiting for this
 *   message", for good. They are kept apart now, sealed exactly as they went out (`keep` and `kept`).
 * - A row isn't quite what went out: a quote or a tag stands beside the words, and keys can be plain JSON.
 *   `fromRow` puts it back together. A message that was deleted for everyone isn't sent again.
 * - What we don't have isn't sent. An empty message helps nobody.
 * - Whoever asks only names a message, and Baileys looks no further. So `sendAgain` does: it must be one of
 *   ours (or somebody could have their own words sent out in our name), from the chat that asks, and an
 *   edit of a message that is gone since is gone too.
 */
export const KEPT_SECONDS = 30 * 24 * 60 * 60; // as long as WhatsApp itself holds a message for a phone that is off

export const keptKey = (instanceId: string, id: string) => `send_again:${instanceId}:${id}`;

const changeIn = (message?: proto.IMessage | null) =>
  message?.protocolMessage ?? message?.editedMessage?.message?.protocolMessage;

export interface Sent {
  row: (id: string) => Promise<any>;
  sealed: (id: string) => Promise<unknown>;
  /** The number behind a hidden id, if we know it. */
  numberOf: (lid: string) => Promise<string | null | undefined>;
}

/** What goes out again to the chat that asks, or nothing. */
export async function sendAgain(asked: proto.IMessageKey, sent: Sent): Promise<proto.IMessage | undefined> {
  const row = await sent.row(asked.id);
  if (row?.message) {
    return row.key?.fromMe === true && (await sameChat(asked.remoteJid, row.key, sent)) ? fromRow(row) : undefined;
  }
  const message = kept(await sent.sealed(asked.id));
  const change = changeIn(message);
  if (!change?.key || !(await sameChat(asked.remoteJid, change.key, sent))) return undefined;
  if (change.type === proto.Message.ProtocolMessage.Type.MESSAGE_EDIT) {
    const about = await sent.row(change.key.id);
    if (!about?.message || about.key?.deleted) return undefined;
  }
  return message;
}

/** One person can ask by number or by hidden id. Only a chat that is surely another one is turned away. */
async function sameChat(asked: string | null | undefined, key: any, sent: Sent): Promise<boolean> {
  if (!asked) return false;
  const person = (jid: string) => /@(s\.whatsapp\.net|c\.us|lid|hosted|hosted\.lid)$/.test(jid);
  const hidden = (jid: string) => jid.endsWith('lid');
  const number = async (jid: string) => (hidden(jid) && (await sent.numberOf(jid))) || jid;
  const from = await number(asked);
  for (const jid of [key.remoteJid, key.remoteJidAlt]) {
    if (typeof jid !== 'string' || !jid) continue;
    if (!person(asked) || !person(jid)) {
      if (asked === jid) return true;
      continue;
    }
    const to = await number(jid);
    if (areJidsSameUser(from, to) || areJidsSameUser(asked, jid) || hidden(from) !== hidden(to)) return true;
  }
  return false;
}

/** An edit or a delete for everyone, sealed; null for everything that has a row of its own. */
export function keep(message?: proto.IMessage | null): string | null {
  const change = changeIn(message);
  const { REVOKE, MESSAGE_EDIT } = proto.Message.ProtocolMessage.Type;
  if (!change?.key?.id || ![REVOKE, MESSAGE_EDIT].includes(change.type)) return null;
  return Buffer.from(proto.Message.encode(message).finish()).toString('base64');
}

export function kept(sealed: unknown): proto.IMessage | undefined {
  return typeof sealed === 'string' && sealed ? proto.Message.decode(Buffer.from(sealed, 'base64')) : undefined;
}

/** Bytes that were written down as { "0": 12, "1": 200, … } or { type: "Buffer", data: […] } are bytes again. */
function withBytes(value: any): any {
  if (!value || typeof value !== 'object' || value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return value.map(withBytes);
  if (value.type === 'Buffer' && Array.isArray(value.data)) return Uint8Array.from(value.data);
  const keys = Object.keys(value);
  if (keys.length && keys.every((key, i) => key === String(i) && Number.isInteger(value[key]))) {
    return Uint8Array.from(Object.values(value) as number[]);
  }
  return Object.fromEntries(keys.map((key) => [key, withBytes(value[key])]));
}

export function fromRow(row: { key?: any; message?: any; contextInfo?: any }): proto.IMessage | undefined {
  if (!row?.message || row.key?.deleted) return undefined;
  const { conversation, ...rest } = row.message;
  const beside = row.contextInfo && Object.keys(row.contextInfo).length ? row.contextInfo : undefined;
  if (typeof conversation !== 'string' || (!beside && !rest.extendedTextMessage)) return tidy(row.message);
  const contextInfo = beside ?? rest.extendedTextMessage.contextInfo;
  return (
    tidy({ ...rest, extendedTextMessage: { ...rest.extendedTextMessage, text: conversation, contextInfo } }) ??
    tidy(row.message)
  );
}

function tidy(message: any): proto.IMessage | undefined {
  try {
    return proto.Message.fromObject(withBytes(message));
  } catch {
    return undefined;
  }
}
