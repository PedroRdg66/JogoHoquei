'use strict';
/*
 * Servidor online do Hóquei em Patins
 * - Salas 1v1 (presença partilhada, como o jogo espera)
 * - Salas abertas (lista de quem está à espera de adversário)
 * - Ranking (guardado em ficheiro JSON)
 * - Serve também o jogo (public/index.html), se existir
 *
 * Variáveis de ambiente (todas opcionais):
 *   PORT         porta (por defeito 8080)
 *   DATA_FILE    ficheiro do ranking (por defeito ./data.json)
 *   ORIGINS      origens permitidas, separadas por vírgula (ex.: https://meusite.pt). Vazio = qualquer.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = +process.env.PORT || 8080;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const ORIGINS = (process.env.ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);

const MAX_MSG = 16 * 1024;       // tamanho máximo de uma mensagem
const MAX_ROOM = 8;              // pessoas por sala
const MAX_ROOMS_PER_CLIENT = 3;
const RATE = 90;                 // mensagens por segundo (média)
const BURST = 180;
const MAX_DOC = 2048;            // bytes por documento
const ALLOWED = new Set(['rank', 'salas']);
const SALA_TTL = 5 * 60 * 1000;

// ---------- armazenamento ----------
const store = { rank: {}, salas: {} };
try {
  const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  if (d && d.rank && typeof d.rank === 'object') store.rank = d.rank;
} catch (e) { /* primeira execução */ }
let dirty = false;
function save() {
  if (!dirty) return;
  dirty = false;
  fs.writeFile(DATA_FILE + '.tmp', JSON.stringify({ rank: store.rank }), err => {
    if (err) { dirty = true; return console.error('erro a guardar:', err.message); }
    fs.rename(DATA_FILE + '.tmp', DATA_FILE, () => {});
  });
}
setInterval(save, 10000);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { dirty = true; try { fs.writeFileSync(DATA_FILE, JSON.stringify({ rank: store.rank })); } catch (e) {} process.exit(0); });

// ---------- HTTP (jogo estático + saúde) ----------
const PUB = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, clients: wss.clients.size, rooms: rooms.size })); }
  let p = path.normalize(decodeURIComponent(url)).replace(/^(\.\.[\/\\])+/, '');
  if (p === '/' || p === '\\') p = '/index.html';
  const file = path.join(PUB, p);
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('Hóquei em Patins · servidor online ativo.'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  });
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({
  server,
  maxPayload: MAX_MSG,
  verifyClient: ({ origin }) => !ORIGINS.length || !origin || ORIGINS.includes(origin)
});

const rooms = new Map();   // nome -> Map(peerId -> {c, presence})
const subs = new Map();    // colecao -> Set<{c, sid}>
let seq = 0;

const send = (c, o) => { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(o)); };
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const validRoom = n => typeof n === 'string' && /^[a-zA-Z0-9_.-]{1,48}$/.test(n);

function mergePresence(base, patch) {
  for (const k of Object.keys(patch)) { if (patch[k] === null) delete base[k]; else base[k] = patch[k]; }
  return base;
}

function leaveRoom(c, name) {
  const r = rooms.get(name);
  if (!r || !r.has(c.peer)) return;
  r.delete(c.peer);
  c.rooms.delete(name);
  for (const o of r.values()) send(o.c, { t: 'l', room: name, peer: c.peer });
  if (!r.size) rooms.delete(name);
}

function cleanDoc(col, d) {
  if (!isObj(d)) return null;
  const out = {};
  for (const k of Object.keys(d).slice(0, 24)) {
    const v = d[k];
    if (!/^[a-zA-Z0-9_]{1,12}$/.test(k)) continue;
    if (typeof v === 'number' && isFinite(v)) out[k] = Math.max(-1e9, Math.min(1e9, v));
    else if (typeof v === 'string') out[k] = v.slice(0, 40);
  }
  if (col === 'salas') { out.ts = Date.now(); out.c = String(out.c || '').replace(/\D/g, '').slice(0, 5); }
  if (col === 'rank') out.ts = Date.now();
  return JSON.stringify(out).length <= MAX_DOC ? out : null;
}

const snapTimers = new Map();
function pushSnap(col) {
  if (snapTimers.has(col)) return;
  snapTimers.set(col, setTimeout(() => {
    snapTimers.delete(col);
    const set = subs.get(col);
    if (!set || !set.size) return;
    const docs = Object.entries(store[col]).map(([id, data]) => ({ id, data }));
    for (const s of set) send(s.c, { t: 'snap', sid: s.sid, docs });
  }, 250));
}

wss.on('connection', (ws, req) => {
  const c = { ws, uid: '', peer: 'p' + (++seq).toString(36) + crypto.randomBytes(3).toString('hex'), rooms: new Set(), subs: new Set(), tokens: BURST, last: Date.now(), ip: req.socket.remoteAddress };
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', raw => {
    const now = Date.now();
    c.tokens = Math.min(BURST, c.tokens + (now - c.last) / 1000 * RATE);
    c.last = now;
    if (--c.tokens < 0) return;           // demasiado rápido: ignora
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!isObj(m) || typeof m.t !== 'string') return;

    if (m.t === 'hello') {
      if (c.uid || typeof m.tok !== 'string' || m.tok.length < 16 || m.tok.length > 64) return;
      c.uid = crypto.createHash('sha256').update(m.tok).digest('hex').slice(0, 16);
      return send(c, { t: 'hi', uid: c.uid, peer: c.peer });
    }
    if (!c.uid) return;

    switch (m.t) {
      case 'join': {
        if (!validRoom(m.room) || c.rooms.size >= MAX_ROOMS_PER_CLIENT) return;
        let r = rooms.get(m.room);
        if (!r) rooms.set(m.room, r = new Map());
        if (r.has(c.peer)) return;
        if (r.size >= MAX_ROOM) return send(c, { t: 'full', room: m.room });
        const list = [...r.entries()].map(([peer, o]) => ({ peer, presence: o.presence }));
        const me = { c, presence: {} };
        r.set(c.peer, me);
        c.rooms.add(m.room);
        send(c, { t: 'list', room: m.room, list });
        for (const [peer, o] of r) if (peer !== c.peer) send(o.c, { t: 'j', room: m.room, peer: c.peer, presence: {} });
        break;
      }
      case 'leave': if (validRoom(m.room)) leaveRoom(c, m.room); break;
      case 'pres': {
        const r = rooms.get(m.room);
        const me = r && r.get(c.peer);
        if (!me || !isObj(m.p)) return;
        mergePresence(me.presence, m.p);
        if (JSON.stringify(me.presence).length > 8192) { me.presence = {}; return; }
        const out = JSON.stringify({ t: 'p', room: m.room, peer: c.peer, patch: m.p });
        for (const [peer, o] of r) if (peer !== c.peer && o.c.ws.readyState === 1) o.c.ws.send(out);
        break;
      }
      case 'set': {
        const [col, id, extra] = String(m.path || '').split('/');
        if (extra !== undefined || !ALLOWED.has(col) || id !== c.uid) return;   // só podes escrever no teu documento
        const d = cleanDoc(col, m.d);
        if (!d) return;
        store[col][id] = d;
        if (col === 'rank') dirty = true;
        pushSnap(col);
        break;
      }
      case 'del': {
        const [col, id, extra] = String(m.path || '').split('/');
        if (extra !== undefined || !ALLOWED.has(col) || id !== c.uid) return;
        if (store[col][id]) { delete store[col][id]; if (col === 'rank') dirty = true; pushSnap(col); }
        break;
      }
      case 'get': {
        const [col, id] = String(m.path || '').split('/');
        if (!ALLOWED.has(col)) return;
        const d = store[col][id];
        send(c, { t: 'doc', rid: m.rid, exists: !!d, data: d || null });
        break;
      }
      case 'sub': {
        if (!ALLOWED.has(m.col) || c.subs.size >= 6) return;
        const s = { c, sid: m.sid, col: m.col };
        if (!subs.has(m.col)) subs.set(m.col, new Set());
        subs.get(m.col).add(s);
        c.subs.add(s);
        send(c, { t: 'snap', sid: m.sid, docs: Object.entries(store[m.col]).map(([id, data]) => ({ id, data })) });
        break;
      }
      case 'unsub': {
        for (const s of c.subs) if (s.sid === m.sid) { c.subs.delete(s); const set = subs.get(s.col); if (set) set.delete(s); }
        break;
      }
    }
  });

  ws.on('close', () => {
    for (const name of [...c.rooms]) leaveRoom(c, name);
    for (const s of c.subs) { const set = subs.get(s.col); if (set) set.delete(s); }
    if (c.uid && store.salas[c.uid]) { delete store.salas[c.uid]; pushSnap('salas'); }
  });
  ws.on('error', () => {});
});

// limpeza: ligações mortas e salas abertas antigas
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  }
  const lim = Date.now() - SALA_TTL;
  let ch = false;
  for (const [id, d] of Object.entries(store.salas)) if ((d.ts || 0) < lim) { delete store.salas[id]; ch = true; }
  if (ch) pushSnap('salas');
}, 30000);

server.listen(PORT, () => console.log(`Servidor online ativo na porta ${PORT}`));
