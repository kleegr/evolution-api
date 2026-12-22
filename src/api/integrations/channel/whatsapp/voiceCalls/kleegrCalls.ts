/**
 * Kleegr calls: lends a connected number's WhatsApp link to Kleegr's own call
 * service, so one scan carries messages, statuses and calls.
 *
 * Off for every number until the call service opens that number's event stream,
 * and off again when the stream closes. KLEEGR_CALLS=off keeps it off for all.
 * Nothing here dials out: the call service connects to us, with a key made from
 * this server's own API key that opens nothing else. It can only send call
 * stanzas, and never sees messages or this number's own keys. The sound itself
 * doesn't pass through this server.
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { EventEmitter } from 'events';
import express, { NextFunction, Request, Response, Router } from 'express';

type Node = { tag: string; attrs: Record<string, string>; content?: Node[] | string | Uint8Array };

/** The parts of a Baileys socket that calls use. */
export interface CallSocket {
  ws: { on: (event: string, handler: (node: Node) => void) => unknown };
  ev: { on: (event: any, handler: (update: any) => void) => unknown };
  authState: {
    creds: { me?: { id?: string; lid?: string }; account?: unknown; platform?: string };
    keys: { get: (type: any, ids: string[]) => Promise<Record<string, any>> | Record<string, any> };
  };
  sendNode: (node: any) => Promise<unknown>;
  getUSyncDevices: (
    jids: string[],
    useCache: boolean,
    ignoreZeroDevices: boolean,
  ) => Promise<{ user: string; device?: number; jid?: string }[]>;
  assertSessions: (jids: string[], force?: boolean) => Promise<unknown>;
  createParticipantNodes: (
    jids: string[],
    message: any,
    extraAttrs?: any,
  ) => Promise<{ nodes: any[]; shouldIncludeDeviceIdentity: boolean }>;
  signalRepository: {
    decryptMessage: (opts: { jid: string; type: 'pkmsg' | 'msg'; ciphertext: Uint8Array }) => Promise<Uint8Array>;
    lidMapping?: { getLIDForPN: (pn: string) => Promise<string | null | undefined> };
  };
}

type Line = {
  bus: EventEmitter;
  socket?: CallSocket;
  open: boolean;
  version: string;
  identity: (account: any) => Uint8Array;
};

const WAKE_MS = 20_000;
const lines = new Map<string, Line>();

const allowed = () => (process.env.KLEEGR_CALLS || '').trim().toLowerCase() !== 'off';

/** The call service's key. The WhatsApp app makes the same one (lib/wa-app/voice-server.ts). */
export const kleegrCallsKey = (apiKey: string) => createHmac('sha256', apiKey).update('kleegr-calls-v1').digest('hex');

const bare = (jid?: string | null) => (jid || '').replace(/:\d+(?=@)/, '');
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

/** Stanzas travel as JSON, with binary content as { b: base64 }. */
export function packNode(node: Node): any {
  const { tag, attrs, content } = node;
  if (content === undefined || content === null) return { tag, attrs };
  if (Array.isArray(content)) return { tag, attrs, content: content.map(packNode) };
  return { tag, attrs, content: typeof content === 'string' ? content : { b: base64(content) } };
}

export function unpackNode(node: any): Node {
  if (!node || typeof node.tag !== 'string' || !node.tag) throw new Error('bad stanza');
  const attrs: Record<string, string> = {};
  for (const [name, value] of Object.entries(node.attrs || {})) attrs[name] = String(value);
  const { content } = node;
  if (content === undefined || content === null) return { tag: node.tag, attrs };
  if (Array.isArray(content)) return { tag: node.tag, attrs, content: content.map(unpackNode) };
  if (typeof content === 'string') return { tag: node.tag, attrs, content };
  if (typeof content.b !== 'string') throw new Error('bad stanza');
  return { tag: node.tag, attrs, content: Buffer.from(content.b, 'base64') };
}

/** Messages carry 1 to 16 padding bytes, each saying how many there are. */
function unpad(bytes: Uint8Array): Uint8Array {
  const n = bytes[bytes.length - 1];
  if (!n || n > 16 || n > bytes.length) throw new Error('bad padding');
  return bytes.subarray(0, bytes.length - n);
}

function lineOf(name: string): Line {
  let line = lines.get(name);
  if (!line) {
    line = { bus: new EventEmitter(), open: false, version: '', identity: () => new Uint8Array() };
    line.bus.setMaxListeners(20);
    lines.set(name, line);
  }
  return line;
}

const hello = (line: Line) => {
  const creds = line.socket?.authState.creds;
  return {
    open: line.open,
    id: creds?.me?.id || '',
    lid: creds?.me?.lid || '',
    platform: creds?.platform || '',
    version: line.version,
  };
};

/** Called for every new connection of a number, before it opens. */
export function attachKleegrCalls(
  name: string,
  socket: CallSocket,
  about: { version: string; identity: (account: any) => Uint8Array },
) {
  const line = lineOf(name);
  Object.assign(line, { socket, open: false, ...about });
  // A number's older connection must not speak for its new one.
  const ours = () => line.socket === socket;
  const wanted = () => ours() && line.bus.listenerCount('event') > 0;
  socket.ws.on('CB:call', (node) => wanted() && line.bus.emit('event', 'call', packNode(node)));
  socket.ws.on('CB:ack,class:call', (node) => wanted() && line.bus.emit('event', 'ack', packNode(node)));
  socket.ev.on('connection.update', ({ connection }) => {
    if (!ours() || (connection !== 'open' && connection !== 'close')) return;
    line.open = connection === 'open';
    // Baileys saves the number's hidden id in the same turn.
    setImmediate(() => {
      if (!ours()) return;
      line.bus.emit('event', 'line', hello(line));
      // A closed connection is never used again (a reconnect makes a new one), so don't hold on to it.
      if (!line.open) line.socket = undefined;
    });
  });
}

/** Forget a number that was removed or logged out. */
export function detachKleegrCalls(name: string) {
  const line = lines.get(name);
  if (!line) return;
  line.socket = undefined;
  line.open = false;
  line.bus.emit('event', 'line', hello(line));
}

const guard = (apiKey: () => string) => (req: Request, res: Response, next: NextFunction) => {
  const secret = apiKey();
  if (!allowed() || !secret) return res.status(404).json({ error: 'off' });
  const given = Buffer.from(String(req.headers['x-kleegr-calls-key'] || ''));
  const wanted = Buffer.from(kleegrCallsKey(secret));
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return res.status(401).json({ error: 'key' });
  next();
};

function events(req: Request, res: Response) {
  const line = lines.get(req.params.instance);
  if (!line) return res.status(404).json({ error: 'no_instance' });
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send('line', hello(line));
  const wake = setInterval(() => res.write(': \n\n'), WAKE_MS);
  line.bus.on('event', send);
  res.on('close', () => {
    clearInterval(wake);
    line.bus.off('event', send);
  });
}

type Work = (socket: CallSocket, line: Line, body: any) => Promise<unknown>;

/** Runs work on a connected number. An error's text can hold ids, so only its kind goes out. */
const on = (work: Work) => async (req: Request, res: Response) => {
  const line = lines.get(req.params.instance);
  if (!line?.bus.listenerCount('event')) return res.status(409).json({ error: 'off' });
  if (!line.socket || !line.open) return res.status(409).json({ error: 'offline' });
  try {
    res.json(await work(line.socket, line, req.body || {}));
  } catch (error) {
    const known = error instanceof CallError;
    res.status(known ? 422 : 502).json({ error: known ? error.message : 'failed' });
  }
};
class CallError extends Error {}

/** Who to ring: the person's hidden id, their devices and, when we have it, their privacy token. */
const peer: Work = async (socket, _line, { number, lid: known }) => {
  let lid = /^\d+@lid$/.test(known || '') ? known : '';
  let phone = '';
  if (!lid) {
    if (!/^[1-9]\d{6,14}$/.test(number || '')) throw new CallError('number');
    phone = `${number}@s.whatsapp.net`;
    const look = async () => bare(await socket.signalRepository.lidMapping?.getLIDForPN(phone));
    lid = await look();
    if (!lid) {
      // Asking for a number's devices also teaches Baileys its hidden id.
      await socket.getUSyncDevices([phone], false, false);
      lid = await look();
    }
    if (!lid) throw new CallError('not_on_whatsapp');
  }
  const devices = (await socket.getUSyncDevices([lid], false, false)).map((d) => d.jid).filter(Boolean);
  if (!devices.length) throw new CallError('not_on_whatsapp');
  let token = '';
  for (const jid of [lid, phone].filter(Boolean)) {
    const saved = (await socket.authState.keys.get('tctoken', [jid]))?.[jid]?.token;
    if (saved?.length) token = base64(saved);
    if (token) break;
  }
  return { lid, devices, token };
};

/** A call's key, encrypted for each of the other person's devices. */
const encrypt: Work = async (socket, line, { key, devices }) => {
  const callKey = Buffer.from(String(key || ''), 'base64');
  const jids: string[] = Array.isArray(devices) ? devices.filter((d) => /^\d+(:\d+)?@[a-z.]+$/.test(d)) : [];
  if (callKey.length !== 32 || !jids.length || jids.length > 100) throw new CallError('body');
  await socket.assertSessions(jids, false);
  const keys: { device: string; type: string; ciphertext: string }[] = [];
  let fresh = false;
  const make = async (list: string[]) => {
    const made = await socket.createParticipantNodes(list, { call: { callKey } }, { count: '0' });
    fresh = fresh || made.shouldIncludeDeviceIdentity;
    for (const node of made.nodes) {
      const enc = node.content?.find((c: any) => c.tag === 'enc');
      if (enc) keys.push({ device: node.attrs.jid, type: enc.attrs.type, ciphertext: base64(enc.content) });
    }
  };
  try {
    await make(jids);
  } catch {
    // One device without a session fails the whole lot: leave only that one out.
    keys.length = 0;
    for (const jid of jids) await make([jid]).catch(() => undefined);
  }
  if (!keys.length) throw new CallError('no_session');
  return { keys, identity: fresh ? base64(line.identity(socket.authState.creds.account)) : '' };
};

/** The key of a call that comes in, as the serialized message it was sent in. */
const decrypt: Work = async (socket, _line, { from, type, ciphertext }) => {
  if ((type !== 'pkmsg' && type !== 'msg') || typeof from !== 'string' || !from.includes('@'))
    throw new CallError('body');
  let jid = from;
  if (from.endsWith('@s.whatsapp.net')) {
    const lid = await socket.signalRepository.lidMapping?.getLIDForPN(from);
    if (lid) jid = lid;
  }
  const message = await socket.signalRepository.decryptMessage({
    jid,
    type,
    ciphertext: Buffer.from(String(ciphertext || ''), 'base64'),
  });
  return { message: base64(unpad(message)) };
};

/** Puts a call stanza on the wire, and nothing else than a call stanza. */
const send: Work = async (socket, _line, { node }) => {
  const stanza = unpackNode(node);
  if (stanza.tag !== 'call' && !(stanza.tag === 'ack' && stanza.attrs.class === 'call')) throw new CallError('stanza');
  if (!stanza.attrs.id || !stanza.attrs.to) throw new CallError('stanza');
  await socket.sendNode(stanza);
  return { ok: true };
};

export function kleegrCallsRouter(apiKey: () => string): Router {
  const router = express.Router();
  router.use(guard(apiKey));
  router.get('/:instance/events', events);
  router.post('/:instance/peer', on(peer));
  router.post('/:instance/encrypt', on(encrypt));
  router.post('/:instance/decrypt', on(decrypt));
  router.post('/:instance/send', on(send));
  return router;
}
