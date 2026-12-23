import { proto } from 'baileys';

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
 */
export const KEPT_SECONDS = 30 * 24 * 60 * 60; // as long as WhatsApp itself holds a message for a phone that is off

export const keptKey = (instanceId: string, id: string) => `send_again:${instanceId}:${id}`;

/** An edit or a delete for everyone, sealed; null for everything that has a row of its own. */
export function keep(message?: proto.IMessage | null): string | null {
  const change = message?.protocolMessage ?? message?.editedMessage?.message?.protocolMessage;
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
