/* Quiz Poker - Client
 * Anmeldung, Tischansicht, Poker-Bietrunde, Schaetzen und Profilbild. */

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  let socket = null;
  let me = null;
  let state = null;
  let tick = null;
  let lastAction = '';

  const fmt = (n) => {
    if (n === null || n === undefined || n === '' || Number.isNaN(Number(n))) return '-';
    const v = Math.round(Number(n) * 100) / 100;
    return v.toLocaleString('de-DE', { maximumFractionDigits: Number.isInteger(v) ? 0 : 2 });
  };

  function toast(text, bad = true) {
    const el = document.createElement('div');
    el.className = 'toast' + (bad ? ' toast--bad' : '');
    el.textContent = text;
    $('toasts').appendChild(el);
    setTimeout(() => el.remove(), 4000);
  }

  function showScreen(which) {
    $('screen-start').classList.toggle('is-active', which === 'start');
    $('screen-game').classList.toggle('is-active', which === 'game');
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function enterGame(res) {
    me = { id: res.id, name: $('input-name').value.trim() };
    showScreen('game');
    startClock();
  }

  /* --------------------------- Verbindung -------------------------- */

  socket = io();
  socket.on('connect', () => { if (lastAction) retryLast(); });
  socket.on('connect_error', () => {
    $('start-error').textContent = 'Keine Verbindung zum Server. Warte einen Moment und versuch es nochmal.';
  });
  socket.on('state', (s) => { state = s; render(); });
  socket.on('gm', (data) => renderGm(data));
  socket.on('toast', (msg) => toast(msg));
  socket.on('connect', () => { $('start-error').textContent = ''; });

  /* --------------------------- Anmeldung --------------------------- */

  function withAck(event, payload, button) {
    const original = button.textContent;
    button.disabled = true;
    button.textContent = 'Verbinde ...';
    lastAction = { event, payload, button, original };
    let answered = false;
    const fail = setTimeout(() => {
      if (answered) return;
      button.disabled = false;
      button.textContent = original;
      $('start-error').textContent =
        'Der Server hat nicht geantwortet. Beim ersten Aufruf braucht er manchmal eine Minute - bitte nochmal versuchen.';
    }, 20000);
    socket.emit(event, payload, (res) => {
      answered = true;
      clearTimeout(fail);
      button.disabled = false;
      button.textContent = original;
      if (res && res.ok) { lastAction = ''; enterGame(res); }
    });
  }

  function retryLast() {
    const { event, payload, button } = lastAction;
    lastAction = '';
    withAck(event, payload, button);
  }

  $('btn-create').addEventListener('click', () => {
    const name = $('input-name').value.trim();
    if (!name) return ($('start-error').textContent = 'Bitte gib deinen Namen ein.');
    $('start-error').textContent = '';
    withAck('create', { name }, $('btn-create'));
  });

  $('btn-join').addEventListener('click', () => {
    const name = $('input-name').value.trim();
    const code = $('input-code').value.trim().toUpperCase();
    if (!name) return ($('start-error').textContent = 'Bitte gib deinen Namen ein.');
    if (code.length !== 4) return ($('start-error').textContent = 'Der Raumcode hat 4 Zeichen.');
    $('start-error').textContent = '';
    withAck('join', { code, name }, $('btn-join'));
  });

  $('room-code').addEventListener('click', async () => {
    if (!state) return;
    try {
      await navigator.clipboard.writeText(state.code);
      toast(`Raumcode ${state.code} kopiert.`, false);
    } catch { toast(`Raumcode: ${state.code}`, false); }
  });

  /* --------------------------- Zeichnen ---------------------------- */

  function render() {
    if (!state || !me) return;
    const isGm = state.gmId === me.id;
    const mine = state.players.find((p) => p.id === me.id);

    $('room-code').textContent = state.code;
    $('my-role').textContent = isGm ? 'Gamemaster' : 'Spieler';
    $('my-role').classList.toggle('chip--gm', isGm);
    $('my-money').textContent = fmt(mine ? mine.money : 0);
    $('my-stake').textContent = fmt(mine ? mine.committed : 0);
    $('pot-label').textContent = 'Pot ' + fmt(state.betting.pot);
    $('phase-label').textContent = ({
      lobby: 'Lobby', bet: 'Bietrunde', answer: 'Schaetzen',
      showdown: 'Aufdecken', result: 'Ergebnis',
    })[state.phase] || state.phase;
    $('phase-label').className = 'phase phase--' + state.phase;

    renderSeats();
    renderActionPanel(mine, isGm);
    renderQuestion(mine);
    renderGmPanel(isGm);
    renderResult();
    renderProfile();
    renderLog();

    $('gm-panel').classList.toggle('hidden', !isGm);
    $('gm-answers-view').classList.toggle('hidden', !isGm || !state.question || state.phase === 'lobby' || state.phase === 'bet');

    const bb = state.bigBlind;
    $('gm-blinds').textContent =
      `Small Blind ${fmt(state.smallBlind)} · Big Blind ${fmt(bb)} · ` +
      `${state.players.length} Spieler am Tisch`;
  }

  function renderSeats() {
    const list = $('seat-list');
    const b = state.betting;
    list.innerHTML = '';

    state.players.forEach((p) => {
      const li = document.createElement('li');
      const classes = ['seat'];
      if (p.id === me.id) classes.push('seat--me');
      if (p.gm) classes.push('seat--gm');
      if (b.turnId === p.id) classes.push('seat--turn');
      if (p.folded) classes.push('seat--folded');
      if (state.result && state.result.winnerName === p.name) classes.push('seat--winner');
      li.className = classes.join(' ');

      const tags = [];
      if (p.role === 'small') tags.push('<span class="tag-mini tag-mini--blind">Small Blind</span>');
      if (p.role === 'big') tags.push('<span class="tag-mini tag-mini--blind">Big Blind</span>');
      if (b.turnId === p.id) tags.push('<span class="tag-mini tag-mini--turn">am Zug</span>');
      if (p.folded) tags.push('<span class="tag-mini tag-mini--fold">raus</span>');
      else if (state.phase === 'answer' && p.hasAnswer) tags.push('<span class="tag-mini tag-mini--done">geschaetzt</span>');
      if (p.money === 0 && !p.folded) tags.push('<span class="tag-mini tag-mini--blind">all-in</span>');

      const initial = esc((p.name || '?').trim().charAt(0).toUpperCase());
      const avatar = p.image
        ? `<span class="seat__avatar"><img src="${p.image}" alt="" /></span>`
        : `<span class="seat__avatar">${initial}</span>`;

      li.innerHTML =
        avatar +
        `<span class="seat__name">${esc(p.name)}${p.id === me.id ? ' (du)' : ''}</span>` +
        `<span class="seat__numbers">
           <span><em>Geld</em><b class="seat__money-value">${fmt(p.money)}</b></span>
           <span><em>Einsatz</em><b class="seat__stake-value">${fmt(p.committed)}</b></span>
         </span>` +
        `<span class="seat__tags">${tags.join('')}</span>` +
        `<span class="seat__action">${esc(p.lastAction || (state.phase === 'answer' && p.hasAnswer ? 'geschaetzt' : ''))}</span>`;
      list.appendChild(li);
    });
  }

  function renderActionPanel(mine, isGm) {
    const panel = $('action-panel');
    const b = state.betting;
    const myTurn = state.phase === 'bet' && b.turnId === me.id && mine && !mine.folded;
    panel.classList.toggle('hidden', !myTurn);
    if (!myTurn) return;

    const toCall = Math.max(0, b.currentBet - mine.committed);
    $('action-title').textContent = 'Du bist am Zug';
    $('action-sub').textContent = toCall > 0
      ? `${fmt(toCall)} mitgehen oder aussteigen · Pot ${fmt(b.pot)}`
      : `Nichts mitzugehen - checken oder erhoehen · Pot ${fmt(b.pot)}`;

    $('act-check').disabled = toCall > 0;
    $('act-call').disabled = toCall <= 0;
    $('act-call').textContent = toCall > 0 ? `Mitgehen (${fmt(toCall)})` : 'Mitgehen';

    const minimum = b.currentBet + b.minRaise;
    $('min-raise').textContent = fmt(minimum);
    const input = $('raise-input');
    input.min = minimum;
    input.step = state.bigBlind || 1;
    if (!input.value || Number(input.value) < minimum) input.value = minimum;
    $('act-raise').disabled = mine.money <= 0;
  }

  $('act-fold').addEventListener('click', () => socket.emit('act', { action: 'fold' }));
  $('act-check').addEventListener('click', () => socket.emit('act', { action: 'check' }));
  $('act-call').addEventListener('click', () => socket.emit('act', { action: 'call' }));
  $('act-raise').addEventListener('click', () => {
    socket.emit('act', { action: 'raise', amount: Number($('raise-input').value) });
  });

  /* --------------------------- Frage ------------------------------- */

  function renderQuestion(mine) {
    const q = state.question;
    const guess = $('guess-panel');
    const reveal = $('reveal-panel');

    if (!q) {
      $('q-category').textContent = 'Lobby';
      $('q-text').textContent = 'Warte auf den Gamemaster ...';
      guess.classList.add('hidden');
      reveal.classList.add('hidden');
      $('q-hint').textContent = 'Sobald der Gamemaster eine Runde startet, geht es los.';
      return;
    }

    $('q-category').textContent = q.category;
    $('q-text').textContent = q.text;

    const canGuess = state.phase === 'answer' && mine && !mine.folded && !mine.hasAnswer;
    guess.classList.toggle('hidden', !(state.phase === 'answer' && mine && !mine.folded));
    $('guess-input').disabled = !canGuess;
    $('guess-send').disabled = !canGuess;
    $('guess-input').step = q.step || 1;
    $('guess-unit').textContent = q.unit ? `Einheit: ${q.unit}` : '';

    const showing = state.phase === 'showdown' || state.phase === 'result';
    reveal.classList.toggle('hidden', !showing || q.target === null || q.target === undefined);
    if (showing && q.target !== null) {
      $('reveal-target').textContent = fmt(q.target);
      $('reveal-unit').textContent = q.unit || '';
    }

    $('q-hint').textContent = ({
      bet: 'Bietrunde laeuft - wer dran ist, entscheidet. Nach dem Bieten wird geschaetzt.',
      answer: mine && mine.folded
        ? 'Du bist ausgestiegen - schau den anderen zu.'
        : (mine && mine.hasAnswer ? 'Abgegeben. Nur der Gamemaster sieht die Schaetzungen.'
          : 'Tippe deine Zahl ein - wer naeher dran ist, gewinnt am Ende.'),
      showdown: 'Aufdecken: wer naeher dran war, gewinnt den Pot.',
      result: 'Runde beendet - der Gamemaster startet die naechste.',
    })[state.phase] || '';
  }

  function sendGuess() {
    const raw = $('guess-input').value.trim();
    if (raw === '') return toast('Bitte eine Zahl eingeben.');
    if (!Number.isFinite(Number(raw))) return toast('Das ist keine gueltige Zahl.');
    socket.emit('answer', { value: Number(raw) });
    $('guess-input').disabled = true;
    $('guess-send').disabled = true;
  }
  $('guess-send').addEventListener('click', sendGuess);
  $('guess-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); sendGuess(); }
  });

  /* ------------------------- Gamemaster ---------------------------- */

  const DECK = [
    { c: 'Rekorde', q: 'Wie hoch ist der Burj Khalifa?', t: 828, u: 'Meter', s: 10 },
    { c: 'Geographie', q: 'Wie viele Einwohner hat Hamburg?', t: 1900000, u: 'Einwohner', s: 10000 },
    { c: 'Natur', q: 'Wie lang ist der Amazonas?', t: 6440, u: 'Kilometer', s: 50 },
    { c: 'Alltag', q: 'Wie weit ist der Mond entfernt?', t: 384400, u: 'Kilometer', s: 5000 },
    { c: 'Sport', q: 'Wie viele Zuschauer passen ins Camp Nou?', t: 99354, u: 'Plaetze', s: 1000 },
    { c: 'Film', q: 'Wie lang ist der Film Titanic?', t: 194, u: 'Minuten', s: 5 },
  ];

  $('gm-loaddeck').addEventListener('click', () => {
    const p = DECK[Math.floor(Math.random() * DECK.length)];
    $('gm-category').value = p.c;
    $('gm-text').value = p.q;
    $('gm-target').value = p.t;
    $('gm-unit').value = p.u;
    $('gm-step').value = p.s;
    toast('Beispielfrage geladen.', false);
  });

  $('gm-start').addEventListener('click', () => {
    const text = $('gm-text').value.trim();
    if (!text) return toast('Die Frage darf nicht leer sein.');
    const targetRaw = $('gm-target').value.trim();
    if (targetRaw === '' || !Number.isFinite(Number(targetRaw))) return toast('Bitte die richtige Zahl eintragen.');
    socket.emit('startRound', {
      text,
      category: $('gm-category').value,
      target: Number(targetRaw),
      unit: $('gm-unit').value,
      step: Number($('gm-step').value) || 1,
      seconds: Number($('gm-seconds').value) || 0,
      smallBlind: Number($('gm-smallblind').value) || 0,
    });
  });

  $('gm-close-bet').addEventListener('click', () => socket.emit('closeBetting'));
  $('gm-end-questions').addEventListener('click', () => socket.emit('endQuestions'));
  $('gm-next').addEventListener('click', () => socket.emit('nextRound'));

  function renderGmPanel(isGm) {
    if (!isGm) return;
    $('gm-start').disabled = !(state.phase === 'lobby' || state.phase === 'result');
    $('gm-close-bet').disabled = state.phase !== 'bet';
    $('gm-end-questions').disabled = state.phase !== 'answer';
    $('gm-next').disabled = state.phase !== 'result';
  }

  function renderGm(data) {
    const unit = data.unit ? ' ' + data.unit : '';
    const done = data.answers.filter((a) => a.answer !== null).length;
    $('gm-answer-head').textContent =
      `${done} von ${data.answers.length} haben geschaetzt · richtige Zahl: ${fmt(data.target)}${unit} · Pot ${fmt(data.pot)}`;

    const list = $('gm-answer-list');
    list.innerHTML = '';
    data.answers
      .slice()
      .sort((a, b) => (a.distance === null ? Infinity : a.distance) - (b.distance === null ? Infinity : b.distance))
      .forEach((a, i) => {
        const row = document.createElement('div');
        row.className = 'answer-row' + (a.folded ? ' answer-row--fold' : '');
        const dist = a.distance === null ? '-' : (a.distance === 0 ? 'exakt' : `${fmt(a.distance)}${unit}`);
        row.innerHTML =
          `<span class="answer-row__rank">${a.folded ? '-' : i + 1}</span>` +
          `<span class="answer-row__name">${esc(a.name)}${a.folded ? ' (ausgestiegen)' : ''}</span>` +
          `<span class="answer-row__text">${a.folded ? '' : fmt(a.answer) + unit + ' · ' + dist}</span>`;
        list.appendChild(row);
      });
  }

  /* --------------------------- Ergebnis ---------------------------- */

  function renderResult() {
    const card = $('result-card');
    const r = state.result;
    if (!r || state.phase !== 'result') { card.classList.add('hidden'); return; }
    card.classList.remove('hidden');
    const unit = r.unit ? ' ' + r.unit : '';
    $('result-title').textContent =
      `Runde ${r.roundNo} · Ziel ${fmt(r.target)}${unit} · Sieger: ${r.winnerName || '-'} · Pot ${fmt(r.pot)}`;

    const body = $('result-body');
    body.innerHTML = '';
    r.table.forEach((row) => {
      const tr = document.createElement('tr');
      if (row.rank === 1 && row.gained > 0) tr.className = 'is-winner';
      const dist = row.distance === null ? '-' : (row.distance === 0 ? 'exakt' : fmt(row.distance) + unit);
      tr.innerHTML =
        `<td class="num">${row.rank}</td>` +
        `<td>${esc(row.name)}${row.folded ? ' (raus)' : ''}</td>` +
        `<td class="num">${fmt(row.answer)}</td>` +
        `<td class="num">${dist}</td>` +
        `<td class="num">${fmt(row.committed)}</td>` +
        `<td class="num ${row.gained >= 0 ? 'gain--up' : 'gain--down'}">${row.gained >= 0 ? '+' : ''}${fmt(row.gained)}</td>` +
        `<td class="num">${fmt(row.money)}</td>`;
      body.appendChild(tr);
    });
  }

  /* -------------------------- Profilbild --------------------------- */

  function renderProfile() {
    const mine = state.players.find((p) => p.id === me.id);
    const box = $('profile-preview');
    if (mine && mine.image) {
      box.innerHTML = `<img src="${mine.image}" alt="Dein Bild" />`;
      $('image-remove').disabled = false;
    } else {
      box.innerHTML = '<span class="placeholder">Kein Bild</span>';
      $('image-remove').disabled = true;
    }
  }

  $('image-input').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > 500 * 1024) {
      toast('Das Bild ist zu gross. Bitte eines unter 500 KB waehlen.');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      socket.emit('image', { dataUrl: reader.result });
      toast('Bild hochgeladen.', false);
    };
    reader.onerror = () => toast('Das Bild konnte nicht gelesen werden.');
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  $('image-remove').addEventListener('click', () => socket.emit('imageRemove'));

  /* ---------------------------- Protokoll -------------------------- */

  function renderLog() {
    const list = $('log-list');
    list.innerHTML = '';
    state.log.slice().reverse().forEach((entry) => {
      const li = document.createElement('li');
      li.textContent = entry.text;
      list.appendChild(li);
    });
  }

  /* ------------------------------ Uhr ------------------------------ */

  function startClock() {
    if (tick) clearInterval(tick);
    tick = setInterval(() => {
      if (!state) return;
      const d = state.question ? state.question.deadline : null;
      const el = $('timer');
      if (!d || (state.phase !== 'answer')) { el.textContent = ''; return; }
      el.textContent = Math.max(0, Math.round((d - Date.now()) / 1000)) + ' s';
    }, 250);
  }

  showScreen('start');
  window.addEventListener('beforeunload', () => { if (socket) socket.close(); });
})();
