/* Quiz Poker - Client
 * Spielerkarten links und rechts mit Bild, Geld und Einsatz darunter,
 * Poker-Bietrunde mit All-in, Schätzungen nur für den Gamemaster. */

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const letterOf = (n) => esc(String(n || '?').trim().charAt(0).toUpperCase());

  let socket = null;
  let me = null;
  let state = null;
  let tick = null;
  let lastAction = null;
  let resultDismissed = false;
  let gmAnswers = null;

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

  /* --------------------------- Verbindung -------------------------- */

  socket = io();
  socket.on('connect', () => {
    $('start-error').textContent = '';
    if (lastAction) retryLast();
  });
  socket.on('connect_error', () => {
    $('start-error').textContent =
      'Keine Verbindung zum Server. Warte einen Moment und versuch es nochmal.';
  });
  socket.on('state', (s) => { state = s; render(); });
  socket.on('gm', (data) => { gmAnswers = data; if (state) render(); });
  socket.on('toast', (msg) => toast(msg));
  socket.on('kicked', (msg) => { toast(msg); showScreen('start'); });

  /* --------------------------- Anmeldung --------------------------- */

  function withAck(event, payload, button) {
    if (!button) return;
    const original = button.textContent;
    button.disabled = true;
    button.textContent = isGmAction(event) ? 'Verbinde ...' : 'Verbinde ...';
    lastAction = { event, payload, button, original };
    let answered = false;
    const fail = setTimeout(() => {
      if (answered) return;
      button.disabled = false;
      button.textContent = original;
      $('start-error').textContent =
        'Der Server hat nicht geantwortet. Beim ersten Aufruf braucht er manchmal eine Minute - bitte nochmal versuchen.';
    }, 60000);
    socket.emit(event, payload, (res) => {
      answered = true;
      clearTimeout(fail);
      button.disabled = false;
      button.textContent = original;
      if (res && res.ok) {
        lastAction = null;
        me = { id: res.id, name: $('input-name').value.trim() };
        showScreen('game');
        startClock();
      }
    });
  }

  function isGmAction(event) { return event === 'create'; }
  function retryLast() {
    const { event, payload, button } = lastAction;
    lastAction = null;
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
    try { await navigator.clipboard.writeText(state.code); toast(`Raumcode ${state.code} kopiert.`, false); }
    catch { toast(`Raumcode: ${state.code}`, false); }
  });

  /* ---------------------------- Zeichnen --------------------------- */

  function render() {
    if (!state || !me) return;
    const isGm = state.gmId === me.id;
    const mine = state.players.find((p) => p.id === me.id);
    const b = state.betting;

    $('hud-round').textContent = state.roundNo || 1;
    $('hud-pot').textContent = fmt(b.pot);
    $('hud-bet').textContent = fmt(b.currentBet);
    $('hud-blinds').textContent = `${fmt(state.smallBlind)} / ${fmt(state.bigBlind)}`;
    $('hud-money').textContent = fmt(mine ? mine.money : 0);
    $('hud-stake').textContent = fmt(mine ? mine.committed : 0);
    $('room-code').textContent = state.code;
    $('phase-label').textContent = ({
      lobby: 'Lobby', answer: 'Schaetzen', bet: 'Bietrunde',
      showdown: 'Aufdecken', result: 'Ergebnis',
    })[state.phase] || state.phase;
    $('phase-label').className = 'phase phase--' + state.phase;

    renderSeats(isGm);
    renderActionPanel(mine);
    renderQuestion(mine, isGm);
    renderGm(isGm);
    renderResult();
    renderIdentity(isGm, mine);
    renderLog();
  }

  /** Karten links und rechts, der Gamemaster sitzt nicht am Tisch. */
  function renderSeats(isGm) {
    const players = state.players.filter((p) => p.id !== state.gmId);
    const half = Math.ceil(players.length / 2);
    const left = players.slice(0, half);
    const right = players.slice(half);

    fill($('seats-left'), left, 0, isGm);
    fill($('seats-right'), right, half, isGm);
    fill(document.querySelector('.seat-strip'), players, 0, isGm);
  }

  function fill(container, players, offset, isGm) {
    if (!container) return;
    container.innerHTML = '';
    players.forEach((p, i) => container.appendChild(seatCard(p, offset + i, isGm)));
  }

  function seatCard(p, index, isGm) {
    const b = state.betting;
    const el = document.createElement('div');
    const classes = ['seat'];
    if (p.id === me.id) classes.push('seat--me');
    if (b.turnId === p.id) classes.push('seat--turn');
    if (p.folded) classes.push('seat--folded');
    if (p.sittingOut) classes.push('seat--out');
    if (state.result && state.result.winnerName === p.name) classes.push('seat--winner');
    el.className = classes.join(' ');

    const tags = [];
    if (p.sittingOut) tags.push('<span class="tag-mini tag-mini--out">kein Geld - setzt aus</span>');
    if (!p.sittingOut && p.role === 'small') tags.push('<span class="tag-mini tag-mini--blind">Small Blind</span>');
    if (!p.sittingOut && p.role === 'big') tags.push('<span class="tag-mini tag-mini--blind">Big Blind</span>');
    if (b.turnId === p.id) tags.push('<span class="tag-mini tag-mini--turn">am Zug</span>');
    if (p.folded) tags.push('<span class="tag-mini tag-mini--fold">raus</span>');
    else if (state.phase === 'answer' && p.hasAnswer) tags.push('<span class="tag-mini tag-mini--done">geschaetzt</span>');
    else if (state.phase === 'answer') tags.push('<span class="tag-mini">wartet</span>');
    if (p.money === 0 && !p.folded) tags.push('<span class="tag-mini tag-mini--allin">all-in</span>');
    if (index === 0 && state.phase !== 'lobby') tags.push('<span class="tag-mini">Startet</span>');

    const frame = p.image
      ? `<img src="${p.image}" alt="" />`
      : `<span class="initial">${letterOf(p.name)}</span>`;

    // Nur der Gamemaster sieht die Schaetzung unter dem Bild.
    let answerLine = '';
    if (isGm && gmAnswers && state.phase !== 'lobby') {
      const a = gmAnswers.answers.find((x) => x.id === p.id);
      if (a && a.answer !== null && !a.folded) {
        const unit = gmAnswers.unit ? ' ' + gmAnswers.unit : '';
        answerLine = `<div class="seat__answer">${fmt(a.answer)}${esc(unit)}</div>`;
      }
    }

    const stakeText = p.committed > 0 ? fmt(p.committed) : '0';
    const isAllIn = p.money === 0 && !p.folded && p.committed > 0;

    el.innerHTML =
      `<div class="seat__frame">${frame}</div>` +
      `<div class="seat__bar">
         <span class="seat__name">${esc(p.name)}${p.id === me.id ? ' (du)' : ''}</span>
       </div>` +
      `<div class="seat__tags">${tags.join('')}</div>` +
      answerLine +
      `<div class="seat__stats">
         <span class="seat__stat"><em>Geld</em><b class="v-money">${fmt(p.money)}</b></span>
         <span class="seat__stat"><em>Einsatz</em><b class="v-stake${isAllIn ? ' is-allin' : ''}">${stakeText}</b></span>
       </div>`;
    return el;
  }

  function renderActionPanel(mine) {
    const panel = $('action-panel');
    const b = state.betting;
    const myTurn = state.phase === 'bet' && b.turnId === me.id && mine && !mine.folded;
    panel.classList.toggle('hidden', !myTurn);
    if (!myTurn) return;

    const toCall = Math.max(0, b.currentBet - mine.committed);
    $('action-sub').textContent = toCall > 0
      ? `${fmt(toCall)} mitgehen oder aussteigen · Pot ${fmt(b.pot)}`
      : `Nichts mitzugehen - checken oder erhoehen · Pot ${fmt(b.pot)}`;

    $('act-check').disabled = toCall > 0;
    $('act-call').disabled = toCall <= 0;
    $('act-call').textContent = toCall > 0 ? `Mitgehen (${fmt(toCall)})` : 'Mitgehen';
    $('act-allin').disabled = mine.money <= 0;
    $('act-allin').textContent = `All-in (${fmt(mine.money)})`;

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
  $('act-allin').addEventListener('click', () => socket.emit('act', { action: 'allin' }));
  $('act-raise').addEventListener('click', () => {
    socket.emit('act', { action: 'raise', amount: Number($('raise-input').value) });
  });

  /* ---------------------------- Frage ------------------------------ */

  function renderQuestion(mine, isGm) {
    const q = state.question;
    const guess = $('guess-panel');
    const reveal = $('reveal-panel');
    const meta = $('q-meta');

    if (!q) {
      $('q-category').textContent = 'Lobby';
      $('q-text').textContent = 'Warte auf den Gamemaster ...';
      meta.textContent = '';
      guess.classList.add('hidden');
      reveal.classList.add('hidden');
      $('q-hint').textContent = 'Sobald der Gamemaster eine Runde startet, geht es los.';
      return;
    }

    $('q-category').textContent = q.category;
    $('q-text').textContent = q.text;
    meta.textContent = q.unit ? `Antwort in ${q.unit}` : '';

    const iAmPlaying = mine && mine.id !== state.gmId;
    const canGuess = state.phase === 'answer' && iAmPlaying && !mine.folded && !mine.hasAnswer;
    guess.classList.toggle('hidden', !(state.phase === 'answer' && iAmPlaying));
    $('guess-input').disabled = !canGuess;
    $('guess-send').disabled = !canGuess;
    $('guess-input').step = q.step || 1;
    $('guess-unit').textContent = q.unit ? `Einheit: ${q.unit}` : '';

    const showing = state.phase === 'showdown' || state.phase === 'result';
    const hasTarget = q.target !== null && q.target !== undefined;
    reveal.classList.toggle('hidden', !showing || !hasTarget);
    if (showing && hasTarget) {
      $('reveal-target').textContent = fmt(q.target);
      $('reveal-unit').textContent = q.unit || '';
    }

    $('q-hint').textContent = ({
      answer: iAmPlaying && mine.sittingOut
        ? 'Du hast kein Geld mehr - du setzt diese Runde aus. Der Gamemaster kann dir neues Geld geben.'
        : iAmPlaying
        ? (mine.hasAnswer ? 'Schaetzung abgegeben. Sobald alle fertig sind, beginnt die Bietrunde.'
          : 'Tippe deine Zahl ein - wer naeher dran ist, nimmt am Ende den Pot.')
        : (isGm ? 'Die Schaetzungen der Spieler siehst nur du - sie stehen unter ihren Bildern.'
          : 'Warte, bis der Gamemaster die Runde startet.'),
      bet: iAmPlaying ? 'Jetzt wird geboten.' : 'Jetzt wird geboten - du siehst zu.',
      showdown: 'Aufdecken: wer am naechsten dran war, gewinnt den Pot.',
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

  /* -------------------------- Gamemaster --------------------------- */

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
    const raw = $('gm-target').value.trim();
    if (raw === '' || !Number.isFinite(Number(raw))) return toast('Bitte die richtige Zahl eintragen.');
    socket.emit('startRound', {
      text,
      category: $('gm-category').value,
      target: Number(raw),
      unit: $('gm-unit').value,
      step: Number($('gm-step').value) || 1,
      seconds: Number($('gm-seconds').value) || 0,
      smallBlind: Number($('gm-smallblind').value) || 0,
    });
  });

  /** Liste aller Spieler mit einem Feld zum Korrigieren des Geldes. */
  function renderMoneyList() {
    const box = $('gm-money-list');
    const players = state.players.filter((p) => p.id !== state.gmId);
    box.innerHTML = '';

    if (players.length === 0) {
      box.innerHTML = '<p class="hint">Noch keine Spieler am Tisch.</p>';
      return;
    }

    players.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'money-row';

      const name = document.createElement('span');
      name.className = 'money-row__name';
      name.textContent = p.name;

      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.step = '50';
      input.value = p.money;
      input.dataset.for = p.id;

      const save = document.createElement('button');
      save.className = 'btn btn--sm';
      save.textContent = 'Setzen';
      save.addEventListener('click', () => {
        const amount = Number(input.value);
        if (!Number.isFinite(amount) || amount < 0) return toast('Bitte einen Betrag ab 0 eintragen.');
        socket.emit('setPlayerMoney', { id: p.id, amount });
      });

      row.append(name, input, save);
      box.appendChild(row);
    });
  }

  $('gm-setmoney').addEventListener('click', () => {
    const amount = Number($('gm-startmoney').value);
    if (!Number.isFinite(amount) || amount <= 0) return toast('Bitte ein Startgeld groesser als 0 eintragen.');
    socket.emit('setStartMoney', { amount });
  });

  $('gm-close-bet').addEventListener('click', () => socket.emit('closeBetting'));
  $('gm-end-questions').addEventListener('click', () => socket.emit('endQuestions'));
  $('gm-next').addEventListener('click', () => { resultDismissed = false; socket.emit('nextRound'); });
  $('result-close').addEventListener('click', () => { resultDismissed = true; renderResult(); });

  function renderGm(isGm) {
    const panel = $('gm-panel');
    panel.classList.toggle('hidden', !isGm);
    if (!isGm) return;

    $('gm-start').disabled = !(state.phase === 'lobby' || state.phase === 'result');
    $('gm-end-questions').disabled = state.phase !== 'answer';
    $('gm-close-bet').disabled = state.phase !== 'bet';
    $('gm-next').disabled = state.phase !== 'result';
    $('gm-blinds').textContent =
      `Startgeld ${fmt(state.startMoney)} · Small Blind ${fmt(state.smallBlind)} · ` +
      `Big Blind ${fmt(state.bigBlind)} · ` +
      `${state.players.filter((p) => p.id !== state.gmId).length} Spieler am Tisch · ` +
      'der Gamemaster spielt nicht mit';

    // Startgeld nur vor der ersten Runde einstellbar
    $('gm-setmoney').disabled = state.roundNo > 0;
    $('gm-startmoney').disabled = state.roundNo > 0;
    renderMoneyList();

    // Antwort-Übersicht nur fuer den Gamemaster
    if (gmAnswers && state.phase !== 'lobby') {
      $('gm-answers-view').classList.remove('hidden');
      renderGmAnswers(gmAnswers);
    } else {
      $('gm-answers-view').classList.add('hidden');
    }
  }

  function renderGmAnswers(data) {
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
    if (!r || state.phase !== 'result' || resultDismissed) { card.classList.add('hidden'); return; }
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

  /* --------------------- Gamemaster- und eigene Leiste ------------- */

  function renderIdentity(isGm, mine) {
    const gm = state.players.find((p) => p.id === state.gmId);

    // Gamemaster-Karte steht fuer alle sichtbar unten in der Mitte.
    if (gm) {
      $('gm-name').textContent = gm.name;
      paint($('gm-image'), gm);
    }
    // Hochladen darf nur der Gamemaster selbst.
    $('gm-upload').classList.toggle('hidden', !isGm);

    // Eigene Karte links - fuer den Gamemaster entfaellt sie.
    $('my-slot').classList.toggle('hidden', isGm);
    if (mine) {
      $('my-name').textContent = mine.name;
      paint($('my-image'), mine);
      $('image-remove').disabled = !mine.image;
    }
  }

  function paint(box, player) {
    if (!box) return;
    box.innerHTML = player.image ? `<img src="${player.image}" alt="" />` : letterOf(player.name);
  }

  $('image-input').addEventListener('change', uploadImage);
  $('gm-image-input').addEventListener('change', uploadImage);

  function uploadImage(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > 6 * 1024 * 1024) {
      toast('Das Bild ist zu gross. Bitte eines unter 6 MB waehlen.');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      shrink(reader.result, (small) => {
        socket.emit('image', { dataUrl: small });
        toast('Bild hochgeladen.', false);
      });
    };
    reader.onerror = () => toast('Das Bild konnte nicht gelesen werden.');
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  /** Verkleinert das Bild, damit es schnell ueberall ankommt. */
  function shrink(dataUrl, done) {
    const img = new Image();
    img.onload = () => {
      const max = 420;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      let out = canvas.toDataURL('image/jpeg', 0.8);
      if (out.length > 300 * 1024) out = canvas.toDataURL('image/jpeg', 0.6);
      done(out);
    };
    img.onerror = () => done(dataUrl);
    img.src = dataUrl;
  }

  $('image-remove').addEventListener('click', () => socket.emit('imageRemove'));

  /* --------------------------- Protokoll --------------------------- */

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
      if (!d || state.phase !== 'answer') { el.textContent = ''; return; }
      el.textContent = Math.max(0, Math.round((d - Date.now()) / 1000)) + ' s';
    }, 250);
  }

  showScreen('start');
  window.addEventListener('beforeunload', () => { if (socket) socket.close(); });
})();
