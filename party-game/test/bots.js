// 100명 봇 + 운영자로 한 판 전체를 시뮬레이션하는 테스트
// 사용: HOST_PASSWORD=1234 node server.js  →  HOST_PASSWORD=1234 node test/bots.js [인원수] [게임]
const WebSocket = require('ws');
const N = Number(process.argv[2]) || 100;
const GAME = process.argv[3] || 'tap';
const PW = process.env.HOST_PASSWORD || '1234';
const URL = process.env.URL || 'ws://localhost:' + (process.env.PORT || 3000);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const bots = [];
  let started = 0, results = 0, best = null;
  for (let i = 0; i < N; i++) {
    const ws = new WebSocket(URL);
    const b = { ws, token: 'bot' + String(i).padStart(6, '0') + 'xxxx', score: 0, skill: 1 + Math.random() * 9 };
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', name: '봇' + i, token: b.token })));
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      if (m.t === 'state' && m.phase === 'playing' && !b.playing) {
        b.playing = true; started++;
        const wait = m.startAt - (m.now);
        setTimeout(() => {
          const iv = setInterval(() => { b.score += Math.floor(b.skill); ws.send(JSON.stringify({ t: 'score', s: b.score })); }, 1000);
          setTimeout(() => { clearInterval(iv); ws.send(JSON.stringify({ t: 'final', s: b.score })); }, m.endAt - m.now - wait + wait);
        }, wait);
      }
      if (m.t === 'results') { results++; if (m.me && m.me.rank === 1) best = b; b.me = m.me; }
    });
    bots.push(b);
  }
  await sleep(1500);
  const host = new WebSocket(URL);
  await new Promise(r => host.on('open', r));
  let top, finalState;
  host.on('message', (d) => { const m = JSON.parse(d); if (m.t === 'results') top = m; if (m.t === 'state') finalState = m; });
  host.send(JSON.stringify({ t: 'hostAuth', pw: PW }));
  await sleep(300);
  console.log('접속 인원:', finalState.online);
  host.send(JSON.stringify({ t: 'start', game: GAME }));
  const t0 = Date.now();
  while (!top && Date.now() - t0 < 45000) await sleep(200);
  await sleep(500);
  console.log(`게임 시작 수신 ${started}/${N}, 결과 수신 ${results}/${N}, 소요 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log('TOP3:', top.ranking.slice(0, 3).map(r => `${r.rank}위 ${r.name} ${r.score}점`).join(' | '));
  const sorted = top.ranking.every((r, i, a) => !i || a[i - 1].score >= r.score);
  console.log('정렬 정상:', sorted, '| 참가자 수:', top.count);
  process.exit(started === N && results === N && sorted ? 0 : 1);
})();
