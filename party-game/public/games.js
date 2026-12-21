'use strict';
// 각 게임: start(stage, setScore) → stop() 함수를 반환
const Games = {
  tap: {
    emoji: '👆', title: '탭탭 연타',
    desc: '30초 동안 버튼을 최대한 빠르게 연타하세요!',
    start(stage, setScore) {
      let n = 0;
      stage.innerHTML = '<button class="tapbtn" type="button">TAP!</button>';
      const b = stage.firstChild;
      const hit = (e) => { e.preventDefault(); setScore(++n); };
      b.addEventListener('pointerdown', hit);
      return () => { b.removeEventListener('pointerdown', hit); b.disabled = true; };
    },
  },

  mole: {
    emoji: '🐹', title: '두더지 잡기',
    desc: '두더지 🐹 를 터치하면 +1점! 폭탄 💣 을 누르면 -3점!',
    start(stage, setScore) {
      let score = 0, alive = true;
      const t0 = performance.now();
      stage.innerHTML = '<div class="grid3">' + '<div class="hole"><span class="m"></span></div>'.repeat(9) + '</div>';
      const holes = [...stage.querySelectorAll('.hole')];
      const timers = new Set();
      const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; };

      function down(h) { h.classList.remove('up'); h.dataset.k = ''; }
      function spawn() {
        if (!alive) return;
        const p = Math.min(1, (performance.now() - t0) / 30000); // 진행도 0~1: 점점 빨라짐
        const free = holes.filter(h => !h.dataset.k);
        if (free.length) {
          const h = free[Math.floor(Math.random() * free.length)];
          const bomb = Math.random() < 0.2;
          h.dataset.k = bomb ? 'bomb' : 'mole';
          h.firstChild.textContent = bomb ? '💣' : '🐹';
          h.classList.add('up');
          later(() => down(h), 1000 - 450 * p);
        }
        later(spawn, 650 - 330 * p);
      }
      function tap(e) {
        e.preventDefault();
        const h = e.currentTarget, k = h.dataset.k;
        if (!k) return;
        down(h);
        if (k === 'mole') { score += 1; h.classList.add('hit'); }
        else { score = Math.max(0, score - 3); h.classList.add('boom'); }
        later(() => h.classList.remove('hit', 'boom'), 150);
        setScore(score);
      }
      holes.forEach(h => h.addEventListener('pointerdown', tap));
      spawn();
      return () => { alive = false; timers.forEach(clearTimeout); holes.forEach(h => { h.removeEventListener('pointerdown', tap); down(h); }); };
    },
  },

  math: {
    emoji: '🧮', title: '번개 계산',
    desc: '식의 정답을 빠르게 고르세요. 정답 +10점, 오답 -5점!',
    start(stage, setScore) {
      let score = 0, alive = true, ans = 0;
      const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
      stage.innerHTML = '<div><div class="q"></div><div class="opts"></div></div>';
      const q = stage.querySelector('.q'), opts = stage.querySelector('.opts');

      function next() {
        let text;
        const op = rnd(0, 2);
        if (op === 0) { const a = rnd(5, 60), b = rnd(5, 60); ans = a + b; text = `${a} + ${b}`; }
        else if (op === 1) { const a = rnd(20, 99), b = rnd(5, a - 1); ans = a - b; text = `${a} − ${b}`; }
        else { const a = rnd(2, 9), b = rnd(2, 12); ans = a * b; text = `${a} × ${b}`; }
        q.textContent = text + ' = ?';
        const set = new Set([ans]);
        while (set.size < 4) {
          const d = rnd(1, 10) * (Math.random() < 0.5 ? -1 : 1);
          if (ans + d >= 0) set.add(ans + d);
        }
        const arr = [...set].sort(() => Math.random() - 0.5);
        opts.innerHTML = arr.map(v => `<button class="opt" type="button" data-v="${v}">${v}</button>`).join('');
      }
      function pick(e) {
        const b = e.target.closest('.opt');
        if (!b || !alive) return;
        e.preventDefault();
        const ok = Number(b.dataset.v) === ans;
        score = ok ? score + 10 : Math.max(0, score - 5);
        setScore(score);
        document.body.classList.remove('flash-good', 'flash-bad');
        void document.body.offsetWidth;
        document.body.classList.add(ok ? 'flash-good' : 'flash-bad');
        next();
      }
      opts.addEventListener('pointerdown', pick);
      next();
      return () => { alive = false; opts.removeEventListener('pointerdown', pick); opts.innerHTML = ''; };
    },
  },
};
