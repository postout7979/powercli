'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

const PORT = Number(process.env.PORT) || 3000;
const HOST_PASSWORD = process.env.HOST_PASSWORD || String(Math.floor(1000 + Math.random() * 9000));
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const MAX_PLAYERS = 300;

const DURATION = 30000; // 게임 시간
const LEAD = 5000; // 시작 버튼 후 안내/카운트다운 시간
const GRACE = 3000; // 종료 후 최종 점수 수신 대기

// cap: 비정상적으로 높은 점수 방지용 상한
const GAMES = {
  tap: { name: '탭탭 연타', cap: 500 },
  mole: { name: '두더지 잡기', cap: 150 },
  math: { name: '번개 계산', cap: 500 },
};

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};
const ROUTES = { '/': 'index.html', '/host': 'host.html', '/qr': 'qr.html' };

function lanUrls() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) out.push(`http://${i.address}:${PORT}`);
    }
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/api/config') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ publicUrl: PUBLIC_URL || null, lan: lanUrls() }));
  }
  if (p === '/api/qr.svg') {
    const text = (url.searchParams.get('text') || '').slice(0, 300);
    if (!/^https?:\/\//.test(text)) { res.writeHead(400); return res.end('bad text'); }
    try {
      const svg = await QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
      res.writeHead(200, { 'Content-Type': MIME['.svg'], 'Cache-Control': 'public, max-age=3600' });
      return res.end(svg);
    } catch (e) { res.writeHead(500); return res.end('qr error'); }
  }

  const rel = ROUTES[p] || p.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(buf);
  });
});

// ───────────────────────── 게임 상태 ─────────────────────────
const st = { phase: 'lobby', game: null, round: 0, startAt: 0, endAt: 0 };
const players = new Map(); // token -> { token, name, ws, score, total, round, done, doneAt }
const viewers = new Set(); // 운영자/QR 화면 소켓
let lastResults = null; // { game, round, ranking }
let finishTimer = null;

const wss = new WebSocketServer({ server, maxPayload: 2048 });

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function broadcast(obj) {
  const s = JSON.stringify(obj);
  for (const c of wss.clients) if (c.readyState === 1) c.send(s);
}
function toViewers(obj) {
  const s = JSON.stringify(obj);
  for (const c of viewers) if (c.readyState === 1) c.send(s);
}
const online = () => { let n = 0; for (const p of players.values()) if (p.ws && p.ws.readyState === 1) n++; return n; };

function publicState() {
  return {
    t: 'state', now: Date.now(), phase: st.phase, round: st.round,
    game: st.game, gameName: st.game ? GAMES[st.game].name : null,
    startAt: st.startAt, endAt: st.endAt, duration: DURATION,
    online: online(), joined: players.size,
  };
}

let rosterTimer = null;
function scheduleRoster() {
  if (rosterTimer) return;
  rosterTimer = setTimeout(() => {
    rosterTimer = null;
    broadcast(publicState());
    toViewers({ t: 'roster', names: [...players.values()].filter(p => p.ws && p.ws.readyState === 1).map(p => p.name) });
  }, 300);
}

function ranked(list, key) {
  // 동점은 같은 순위 (1,1,3 ...)
  const sorted = [...list].sort((a, b) => b[key] - a[key]);
  let prev = null, rank = 0;
  return sorted.map((p, i) => {
    if (p[key] !== prev) { rank = i + 1; prev = p[key]; }
    return { rank, name: p.name, score: p.score, total: p.total, token: p.token };
  });
}

function sendResultsTo(ws, token) {
  if (!lastResults) return;
  const r = lastResults;
  const msg = { t: 'results', game: r.game, gameName: GAMES[r.game].name, round: r.round, count: r.all.length, ranking: r.top };
  if (token) {
    const me = r.all.find(x => x.token === token);
    if (me) msg.me = { rank: me.rank, score: me.score, total: me.total };
  }
  send(ws, msg);
}

function startGame(game) {
  clearTimeout(finishTimer);
  st.phase = 'playing';
  st.game = game;
  st.round += 1;
  st.startAt = Date.now() + LEAD;
  st.endAt = st.startAt + DURATION;
  for (const p of players.values()) { p.score = 0; p.done = false; p.doneAt = 0; p.round = 0; }
  broadcast(publicState());
  finishTimer = setTimeout(finishGame, LEAD + DURATION + GRACE);
}

function finishGame() {
  if (st.phase !== 'playing') return;
  clearTimeout(finishTimer);
  const part = [...players.values()].filter(p => p.round === st.round);
  for (const p of part) p.total += p.score;
  const all = ranked(part, 'score');
  const totals = new Map(ranked(part, 'total').map(x => [x.token, x.rank]));
  for (const x of all) x.totalRank = totals.get(x.token);
  lastResults = {
    game: st.game, round: st.round, all,
    top: all.slice(0, 30).map(({ rank, name, score, total, totalRank }) => ({ rank, name, score, total, totalRank })),
  };
  st.phase = 'finished';
  broadcast(publicState());
  for (const c of wss.clients) {
    if (viewers.has(c)) sendResultsTo(c, null);
    else if (c.token) sendResultsTo(c, c.token);
  }
}

function resetToLobby() {
  clearTimeout(finishTimer);
  st.phase = 'lobby'; st.game = null; st.startAt = st.endAt = 0;
  broadcast(publicState());
  scheduleRoster();
}

function checkAllDone() {
  if (st.phase !== 'playing' || Date.now() < st.endAt - 200) return;
  const part = [...players.values()].filter(p => p.round === st.round && p.ws && p.ws.readyState === 1);
  if (part.length && part.every(p => p.done)) setTimeout(finishGame, 300);
}

// 1초마다 실시간 TOP10을 운영자/QR 화면에 전송
setInterval(() => {
  if (st.phase !== 'playing' || !viewers.size) return;
  const part = [...players.values()].filter(p => p.round === st.round);
  toViewers({
    t: 'live', now: Date.now(), joined: part.length,
    top: ranked(part, 'score').slice(0, 10).map(({ rank, name, score }) => ({ rank, name, score })),
  });
}, 1000);

// ───────────────────────── 접속 처리 ─────────────────────────
function cleanName(s) {
  s = String(s || '').replace(/[\u0000-\u001f<>&"'`]/g, '').replace(/\s+/g, ' ').trim();
  return Array.from(s).slice(0, 12).join('');
}
function safeEq(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

wss.on('connection', (ws) => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  let msgCount = 0, msgWindow = Date.now();
  send(ws, publicState());

  ws.on('message', (raw) => {
    const now = Date.now();
    if (now - msgWindow > 1000) { msgWindow = now; msgCount = 0; }
    if (++msgCount > 30) return; // 과도한 요청 무시
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;

    switch (m.t) {
      case 'screen':
        viewers.add(ws);
        scheduleRoster();
        if (st.phase === 'finished') sendResultsTo(ws, null);
        break;

      case 'hostAuth':
        if (safeEq(m.pw, HOST_PASSWORD)) {
          ws.isHost = true; viewers.add(ws);
          send(ws, { t: 'hostOk', games: Object.fromEntries(Object.entries(GAMES).map(([k, v]) => [k, v.name])) });
          scheduleRoster();
          if (st.phase === 'finished') sendResultsTo(ws, null);
        } else send(ws, { t: 'hostFail' });
        break;

      case 'start':
        if (!ws.isHost || !GAMES[m.game] || st.phase === 'playing') return;
        startGame(m.game);
        break;

      case 'reset':
        if (!ws.isHost) return;
        resetToLobby();
        break;

      case 'join': {
        const name = cleanName(m.name);
        const token = /^[a-z0-9]{8,40}$/.test(m.token || '') ? m.token : null;
        if (!name || !token) return send(ws, { t: 'joinFail', reason: '이름을 입력해 주세요.' });
        let p = players.get(token);
        if (!p) {
          if (players.size >= MAX_PLAYERS) return send(ws, { t: 'joinFail', reason: '참가 인원이 가득 찼어요.' });
          for (const q of players.values()) {
            if (q.name === name) return send(ws, { t: 'joinFail', reason: '이미 사용 중인 이름이에요. 다른 이름을 입력해 주세요.' });
          }
          p = { token, name, ws: null, score: 0, total: 0, round: 0, done: false, doneAt: 0 };
          players.set(token, p);
        } else if (p.name !== name) {
          for (const q of players.values()) {
            if (q !== p && q.name === name) return send(ws, { t: 'joinFail', reason: '이미 사용 중인 이름이에요.' });
          }
          p.name = name;
        }
        if (p.ws && p.ws !== ws && p.ws.readyState === 1) { p.ws.token = null; p.ws.close(); }
        p.ws = ws; ws.token = token;
        send(ws, { t: 'joined', name: p.name, token });
        send(ws, publicState());
        if (st.phase === 'finished') sendResultsTo(ws, token);
        scheduleRoster();
        break;
      }

      case 'score':
      case 'final': {
        const p = ws.token && players.get(ws.token);
        if (!p || st.phase !== 'playing') return;
        if (now < st.startAt - 1000 || now > st.endAt + GRACE) return;
        const s = Math.max(0, Math.min(GAMES[st.game].cap, Math.floor(Number(m.s) || 0)));
        p.round = st.round;
        if (!p.done) p.score = s;
        if (m.t === 'final' && !p.done) { p.done = true; p.doneAt = now; checkAllDone(); }
        break;
      }
    }
  });

  ws.on('close', () => {
    viewers.delete(ws);
    const p = ws.token && players.get(ws.token);
    if (p && p.ws === ws) { p.ws = null; scheduleRoster(); }
  });
  ws.on('error', () => {});
});

setInterval(() => {
  for (const c of wss.clients) {
    if (!c.alive) { c.terminate(); continue; }
    c.alive = false; c.ping();
  }
}, 30000);

server.listen(PORT, () => {
  const base = PUBLIC_URL || `http://localhost:${PORT}`;
  console.log('\n🎮 파티 게임 서버 실행 중');
  console.log(`  참가자 화면 : ${base}/`);
  console.log(`  QR 화면     : ${base}/qr   (프로젝터/큰 화면에 띄우세요)`);
  console.log(`  운영자 화면 : ${base}/host`);
  console.log(`  운영자 비밀번호: ${HOST_PASSWORD}${process.env.HOST_PASSWORD ? '' : '  (환경변수 HOST_PASSWORD로 고정 가능)'}`);
  const lan = lanUrls();
  if (lan.length) console.log(`  같은 Wi-Fi 접속 주소: ${lan.join(', ')}`);
  console.log('');
});
