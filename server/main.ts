import { randomBytes, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { WebSocketServer } from 'ws';
import { Room, type Send } from '../src/net/room';
import { isKind, type Ask, type Tell } from '../src/net/wire';
import { initPhysics, Race } from '../src/sim/race';
import { isMap, MAP_IDS, trackOf, type MapId } from '../src/sim/maps';

const PORT = Number(process.env.PORT ?? 8792);
const HOST = process.env.HOST ?? '127.0.0.1';
const FILES = join(process.cwd(), 'dist');
const ROOMS = Number(process.env.ROOMS ?? 20);

await initPhysics();
// They take a moment to build, so that happens before anybody is racing.
for (const id of MAP_IDS) new Race(trackOf(id), []).dispose();
const rooms = new Map<string, Room>();

// The game itself is a few plain files.
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg' };
const packed = new Map<string, Buffer>();
const web = createServer(async (req, res) => {
  try {
    const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname));
    const file = join(FILES, path === sep ? 'index.html' : path);
    if (!file.startsWith(FILES + sep)) throw new Error('outside');
    const type = TYPES[extname(file)];
    if (!type) throw new Error('unknown');
    const page = file.endsWith('.html');
    const small = /\bgzip\b/.test(String(req.headers['accept-encoding']));
    // The names of the big files change with their contents, so they can be kept.
    let body = small && !page ? packed.get(file) : undefined;
    if (!body) {
      body = await readFile(file);
      if (small) body = await promisify(gzip)(body);
      if (small && !page) packed.set(file, body);
    }
    res.writeHead(200, {
      'content-type': type, 'cache-control': page ? 'no-cache' : 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff',
      vary: 'accept-encoding', ...(small ? { 'content-encoding': 'gzip' } : {}),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(404).end();
  }
});

// No vowels, so that a code never spells anything, and no letters that look alike.
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';
function newRoom(map: MapId): Room | null {
  if (rooms.size >= ROOMS) return null;
  let code: string;
  do code = Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  while (rooms.has(code));
  const room = new Room(code, map, () => performance.now());
  rooms.set(code, room);
  return room;
}

const sockets = new WebSocketServer({ server: web, path: '/ws', maxPayload: 1024 });
sockets.on('connection', (ws) => {
  let room: Room | null = null;
  let token = '';
  let alive = true;
  const send: Send = (data) => {
    // Old positions are worthless, so a slow connection skips some instead of falling behind.
    if (ws.readyState !== ws.OPEN || (typeof data !== 'string' && ws.bufferedAmount > 8000)) return;
    ws.send(data);
  };
  // Each try at a code needs a connection of its own, which makes guessing slow.
  const no = (why: 'gone' | 'full'): void => {
    send(JSON.stringify({ t: 'no', why } satisfies Tell));
    ws.close();
  };
  ws.on('pong', () => (alive = true));
  const beat = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    ws.ping();
  }, 10_000);
  ws.on('error', () => ws.terminate());
  ws.on('close', () => {
    clearInterval(beat);
    room?.lost(token, send);
  });
  ws.on('message', (data, binary) => {
    if (binary) {
      room?.hear(token, data as Buffer);
      return;
    }
    let ask: Ask;
    try {
      ask = JSON.parse(String(data)) as Ask;
    } catch {
      return;
    }
    if (!ask || typeof ask !== 'object') return;
    if (ask.t === 'join') {
      if (room || ws.readyState !== ws.OPEN || !isKind(ask.kind) || (ask.code && typeof ask.code !== 'string')) return;
      const to = ask.code ? rooms.get(ask.code.toUpperCase()) : newRoom(isMap(ask.map) ? ask.map : 'canyon');
      if (!to) return no(ask.code ? 'gone' : 'full');
      const mine = to.join(send, ask.kind, ask.token, () => randomBytes(12).toString('hex'));
      if (!mine) return no('full');
      [room, token] = [to, mine];
    } else if (room) {
      room.hear(token, ask);
      if (ask.t === 'leave') room = null;
    }
  });
});

setInterval(() => {
  for (const [code, room] of rooms) {
    room.tick();
    if (!room.stale) continue;
    room.close();
    rooms.delete(code);
  }
}, 8);

web.listen(PORT, HOST, () => console.log(`Carpocalypse is on http://${HOST}:${PORT}`));
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => process.exit(0));
