
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const PUBLIC = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB = path.join(DATA_DIR, 'scores.json');
const MAX_TOP = 100, MAX_NAME = 18, MAX_SCORE = 2000000000;
fs.mkdirSync(DATA_DIR, { recursive: true });

let scores = [];
try {
  const data = JSON.parse(fs.readFileSync(DB, 'utf8'));
  if (Array.isArray(data)) scores = data.filter(x =>
    x && typeof x.name === 'string' && Number.isSafeInteger(x.score) &&
    x.score >= 0 && typeof x.id === 'string'
  ).sort((a,b) => b.score-a.score).slice(0, MAX_TOP);
} catch (e) {
  if (e.code !== 'ENOENT') console.error('Could not read score database:', e.message);
}
function save() {
  const tmp = DB + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(scores, null, 2));
  fs.renameSync(tmp, DB);
}
function cleanName(v) {
  return String(v || 'PLAYER').replace(/[<>\\u0000-\\u001f]/g, '')
    .trim().replace(/\\s+/g, ' ').slice(0, MAX_NAME) || 'PLAYER';
}
function leaderboard() {
  return scores.map((s, i) => ({
    rank: i + 1, name: s.name, score: s.score, level: s.level, date: s.date
  }));
}
function send(ws, obj) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}
function broadcast() {
  const payload = JSON.stringify({ type: 'leaderboard', scores: leaderboard() });
  for (const ws of wss.clients) if (ws.readyState === WebSocket.OPEN) ws.send(payload);
}
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.json':'application/json', '.png':'image/png',
  '.svg':'image/svg+xml', '.ico':'image/x-icon' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/health') {
    res.writeHead(200, {'content-type':'application/json'});
    return res.end(JSON.stringify({ ok:true, service:'teeny-winnies-v2', websocket:'/ws' }));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405); return res.end('Method not allowed');
  }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end('Bad path'); }
  if (pathname === '/') pathname = '/index.html';
  const file = path.resolve(PUBLIC, '.' + pathname);
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'content-type': mime[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'x-content-type-options':'nosniff',
      'cache-control': path.extname(file) === '.html' ? 'no-cache' : 'public, max-age=3600'
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
});
const wss = new WebSocketServer({ noServer:true, maxPayload:2048, perMessageDeflate:false });
server.on('upgrade', (req, socket, head) => {
  let pathname = '';
  try { pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname; } catch {}
  if (pathname !== '/ws') { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});
const rate = new WeakMap();
wss.on('connection', ws => {
  ws.isAlive = true;
  send(ws, { type:'leaderboard', scores:leaderboard() });
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return send(ws,{type:'error',message:'Invalid message'}); }
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'get_leaderboard') return send(ws,{type:'leaderboard',scores:leaderboard()});
    if (msg.type !== 'submit') return;
    const now = Date.now(), last = rate.get(ws) || 0;
    if (now - last < 3000) return send(ws,{type:'error',message:'Please wait before submitting another score.'});
    rate.set(ws, now);
    const score = Number(msg.score), level = Math.floor(Number(msg.level));
    if (!Number.isSafeInteger(score) || score < 0 || score > MAX_SCORE ||
        !Number.isFinite(level) || level < 1 || level > 999) {
      return send(ws,{type:'error',message:'Invalid score data.'});
    }
    const entry = { id:crypto.randomUUID(), name:cleanName(msg.name), score,
      level, date:new Date().toISOString() };
    scores.push(entry);
    scores.sort((a,b) => b.score-a.score || a.date.localeCompare(b.date));
    scores = scores.slice(0, MAX_TOP);
    try { save(); } catch (e) {
      console.error('Failed to persist leaderboard:', e);
      return send(ws,{type:'error',message:'Could not save score.'});
    }
    broadcast();
    send(ws,{type:'submitted',record:{name:entry.name,score:entry.score,level:entry.level}});
  });
});
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false; ws.ping();
  }
}, 30000);
wss.on('close', () => clearInterval(heartbeat));
server.listen(PORT, HOST, () => console.log(`Teeny Winnies v2 listening on ${HOST}:${PORT}`));
