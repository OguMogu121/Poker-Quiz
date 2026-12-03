/* Quiz Poker - Client
 * Verantwortlich fuer: Anmeldung, Spiellogik-Anzeige, Bieten,
 * Webcam-Sharing via WebRTC und die "Mund"-Animation pro Antwort. */

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  /* ---------------------------- Zustand ---------------------------- */

  let socket = null;
  let me = null;            // { id, name }
  let code = null;
  let state = null;         // letzter publicState vom Server
  let tick = null;
  let lastEmote = { id: null, kind: null, until: 0 };

  const CAMS = new Map();   // peerId -> RTCPeerConnection
  const STREAMS = new Map(); // peerId -> MediaStream

  /* --------------------------- Hilfsfunktionen --------------------- */

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const letter = (i) => String.fromCharCode(65 + i);

  function toast(text, bad = false) {
    const el = document.createElement('div');
    el.className = 'toast' + (bad ? ' toast--bad' : '');
    el.textContent = text;
    $('toasts').appendChild(el);
    setTimeout(() => el.remove(), 3800);
  }

  function show(screen) {
    $('screen-start').classList.toggle('is-active', screen === 'start');
    $('screen-game').classList.toggle('is-active', screen === 'game');
  }

  /* --------------------------- Anmeldung --------------------------- */

  function connect() {
    socket = io();
    wireSocket();
  }

  function wireSocket() {
    socket.on('state', (s) => {
      state = s;
      code = s.code;
      render();
    });

    socket.on('gm', (data) => renderGm(data));
    socket.on('toast', (msg) => toast(msg, true));

    socket.on('emote', ({ id, kind }) => {
      lastEmote = { id, kind, until: Date.now() + 2200 };
      ensureMouthLayer(id, kind);
      setTimeout(() => ensureMouthLayer(id, null), 2200);
    });

    socket.on('cam:new', ({ id, name }) => {
      addTile(id, name, false);
      ensurePeer(id, false);
      if (localStream) {
        localStream.getTracks().forEach((t) => {
          const sender = CAMS.get(id)?.getSenders().find((s) => s.track?.kind === t.kind);
          if (!sender) CAMS.get(id)?.addTrack(t, localStream);
        });
        makeOffer(id);
      }
    });

    socket.on('cam:signal', async ({ from, name, signal }) => {
      const pc = ensurePeer(from, false);
      addTile(from, name, false);
      try {
        if (signal.sdp) {
          const isOffer = signal.sdp.type === 'offer';
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          if (isOffer) {
            if (localStream) {
              localStream.getTracks().forEach((t) => {
                if (!pc.getSenders().find((s) => s.track === t)) pc.addTrack(t, localStream);
              });
            }
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            socket.emit('cam:signal', { to: from, signal: { sdp: pc.localDescription } });
          }
        } else if (signal.candidate) {
          await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
        }
      } catch (err) {
        console.warn('Signalisierung fehlgeschlagen', err);
      }
    });
  }

  $('btn-create').addEventListener('click', () => {
    const name = $('input-name').value.trim();
    if (!name) return ($('start-error').textContent = 'Bitte gib deinen Namen ein.');
    $('start-error').textContent = '';
    socket.emit('create', { name }, (res) => {
      if (!res?.ok) return;
      me = { id: res.id, name };
      show('game');
      startClock();
    });
  });

  $('btn-join').addEventListener('click', () => {
    const name = $('input-name').value.trim();
    const roomCode = $('input-code').value.trim().toUpperCase();
    if (!name) return ($('start-error').textContent = 'Bitte gib deinen Namen ein.');
    if (roomCode.length !== 4) return ($('start-error').textContent = 'Der Raumcode hat 4 Zeichen.');
    $('start-error').textContent = '';
    socket.emit('join', { code: roomCode, name }, (res) => {
      if (!res?.ok) return;
      me = { id: res.id, name };
      show('game');
      startClock();
    });
  });

  $('room-code').addEventListener('click', async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      toast(`Raumcode ${code} kopiert.`);
    } catch {
      toast(`Raumcode: ${code}`);
    }
  });

  /* ------------------------- Spieloberflaeche ---------------------- */

  function phaseLabel(phase) {
    return {
      lobby: 'Lobby - warte auf Runde',
      bid: 'Phase 1 - Bietrunde',
      answer: 'Phase 2 - Schaetzen',
      reveal: 'Aufloesung',
      result: 'Ergebnis',
    }[phase] || phase;
  }

  const fmt = (n, digits = 2) => {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '-';
    const num = Number(n);
    const rounded = Math.round(num * 100) / 100;
    return rounded.toLocaleString('de-DE', { maximumFractionDigits: roundm(rounded, digits) });
  };
  function roundm(n, digits) {
    if (Number.isInteger(n)) return 0;
    return digits;
  }

  function render() {
    if (!state || !me) return;
    const isGm = state.gmId === me.id;
    const mine = state.players.find((p) => p.id === me.id);

    $('room-code').textContent = state.code;
    $('my-role').textContent = isGm ? 'Gamemaster' : 'Spieler';
    $('my-role').classList.toggle('chip--gm', isGm);
    $('my-money').textContent = mine ? mine.money : 0;
    $('phase-label').textContent = phaseLabel(state.phase);
    $('phase-label').className = 'phase phase--' + state.phase;
    $('q-pot').textContent = 'Pot: ' + state.players.reduce((s, p) => s + (p.bid || 0), 0);

    renderQuestion();
    renderBidPanel(mine);
    renderGmPanel(isGm);
    renderResult();
    renderPlayers();
    renderLog();

    $('gm-panel').classList.toggle('hidden', !isGm);
    $('gm-answers-view').classList.toggle('hidden', !isGm || !state.question);
    syncTiles();
  }

  function renderQuestion() {
    const q = state.question;
    const guessPanel = $('guess-panel');
    const revealPanel = $('reveal-panel');
    const mineP = state.players.find((p) => p.id === me.id);

    if (!q) {
      $('q-category').textContent = 'Lobby';
      $('q-text').textContent = 'Warte auf den Gamemaster ...';
      guessPanel.classList.add('hidden');
      revealPanel.classList.add('hidden');
      $('q-hint').textContent = 'Sobald der Gamemaster eine Runde startet, geht es los.';
      return;
    }

    $('q-category').textContent = q.category;
    $('q-text').textContent = q.text;
    $('guess-unit').textContent = q.unit ? `(${q.unit})` : '';

    const answered = mineP ? mineP.answered : false;
    const guessing = state.phase === 'answer';
    const showing = state.phase === 'reveal' || state.phase === 'result';
    const input = $('guess-input');

    guessPanel.classList.toggle('hidden', !guessing || !mineP);
    guessPanel.classList.toggle('is-locked', answered);
    if (!guessPanel.classList.contains('hidden')) {
      input.step = q.step || 1;
      input.disabled = answered;
      $('guess-send').disabled = answered;
      $('guess-send').textContent = answered ? 'Abgegeben' : 'Schaetzung abgeben';
    }

    revealPanel.classList.toggle('hidden', !showing);
    if (showing) {
      $('reveal-target').textContent = fmt(q.target);
      $('reveal-unit').textContent = q.unit || '';
      renderRevealList(q);
    }

    if (state.phase === 'bid') {
      $('q-hint').textContent = 'Die Frage steht. Setze jetzt deinen Einsatz - geschaetzt wird erst in Phase 2.';
    } else if (guessing) {
      $('q-hint').textContent = answered
        ? 'Abgegeben. Nur der Gamemaster sieht alle Schaetzungen.'
        : 'Tippe deine Zahl ein - wer am naechsten dran ist, hat die beste Hand.';
    } else if (showing) {
      $('q-hint').textContent = 'Wer am naechsten dran lag, hatte die beste Hand.';
    }
  }

  function renderRevealList(q) {
    const box = $('reveal-list');
    const table = state.lastResult?.table;
    box.innerHTML = '';

    if (!table) {
      // In der Reveal-Phase liegt die Tabelle noch nicht vor: nur die eigene Zeile.
      const mineP = state.players.find((p) => p.id === me.id);
      if (mineP && mineP.answered) {
        const row = document.createElement('div');
        row.className = 'reveal-row';
        row.innerHTML =
          `<span class="reveal-row__rank">-</span>` +
          `<span class="reveal-row__name">${esc(mineP.name)}</span>` +
          `<span class="reveal-row__guess">${fmt(mineP.answer)}${q.unit ? ' ' + esc(q.unit) : ''}</span>` +
          `<span class="reveal-row__hand">wartet auf Aufloesung</span>`;
        box.appendChild(row);
      }
      return;
    }

    table.forEach((row) => {
      const hand = state.ranks.find((x) => x.key === row.handRank)?.label || '-';
      const good = (row.handIndex ?? 0) >= 5;
      const el = document.createElement('div');
      el.className = 'reveal-row' +
        (row.rank === 1 ? ' reveal-row--win' : '') +
        (row.rank === 1 ? '' : good ? ' reveal-row--good' : ' reveal-row--weak');
      el.innerHTML =
        `<span class="reveal-row__rank">${row.rank}</span>` +
        `<span class="reveal-row__name">${esc(row.name)}</span>` +
        `<span class="reveal-row__guess">${fmt(row.answer)}${q.unit ? ' ' + esc(q.unit) : ''}</span>` +
        `<span class="reveal-row__hand">${esc(hand)}</span>`;
      box.appendChild(el);
    });
  }

  function renderBidPanel(mine) {
    const panel = $('bid-panel');
    const active = state.phase === 'bid';
    panel.classList.toggle('hidden', !active || !mine);
    if (!active || !mine) return;

    const slider = $('bid-slider');
    slider.max = mine.money;
    slider.step = Math.max(5, state.smallBlind);
    if (Number(slider.value) > mine.money) slider.value = mine.money;
    if (slider.dataset.touched !== '1') slider.value = Math.min(state.bigBlind, mine.money);
    $('bid-value').textContent = mine.madeBid ? mine.bid : slider.value;
    $('bid-send').textContent = mine.madeBid ? 'Gebot aendern' : 'Gebot abgeben';
    $('bid-slider').disabled = false;
  }

  $('bid-slider').addEventListener('input', (e) => {
    $('bid-slider').dataset.touched = '1';
    $('bid-value').textContent = e.target.value;
  });

  document.querySelectorAll('[data-bid]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mine = state?.players.find((p) => p.id === me.id);
      if (!mine) return;
      const slider = $('bid-slider');
      slider.dataset.touched = '1';
      if (btn.dataset.bid === 'min') slider.value = Math.min(state.smallBlind, mine.money);
      if (btn.dataset.bid === 'half') slider.value = Math.floor(mine.money / 2);
      if (btn.dataset.bid === 'all') slider.value = mine.money;
      $('bid-value').textContent = slider.value;
    });
  });

  $('bid-send').addEventListener('click', () => {
    socket.emit('bid', { amount: Number($('bid-slider').value) });
  });

  /* ------------------------ Schaetzung senden ---------------------- */

  function sendGuess() {
    const raw = $('guess-input').value.trim();
    if (raw === '') return toast('Bitte eine Zahl eingeben.', true);
    const value = Number(raw);
    if (!Number.isFinite(value)) return toast('Das ist keine gueltige Zahl.', true);
    socket.emit('answer', { value });
    $('guess-input').disabled = true;
    $('guess-send').disabled = true;
    $('guess-send').textContent = 'Abgegeben';
  }

  $('guess-send').addEventListener('click', sendGuess);
  $('guess-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendGuess();
    }
  });

  /* --------------------------- Gamemaster -------------------------- */

  const DECK = [
    { c: 'Geographie', q: 'Wie viele Einwohner hat Hamburg?', t: 1900000, u: 'Einwohner', s: 10000 },
    { c: 'Rekorde', q: 'Wie hoch ist der Burj Khalifa?', t: 828, u: 'Meter', s: 10 },
    { c: 'Natur', q: 'Wie lang ist der Amazonas?', t: 6440, u: 'Kilometer', s: 50 },
    { c: 'Geschichte', q: 'Wie alt wurde die Berliner Mauer?', t: 28, u: 'Jahre', s: 1 },
    { c: 'Film', q: 'Wie lang ist der Film Titanic?', t: 194, u: 'Minuten', s: 5 },
    { c: 'Sport', q: 'Wie viele Zuschauer passen ins Camp Nou?', t: 99354, u: 'Plaetze', s: 1000 },
    { c: 'Technik', q: 'Wie viele Satelliten umkreisten 2025 die Erde?', t: 11000, u: 'Satelliten', s: 100 },
    { c: 'Alltag', q: 'Wie viele Kilometer ist der Mond entfernt?', t: 384400, u: 'Kilometer', s: 5000 },
  ];

  $('gm-loaddeck').addEventListener('click', () => {
    const pick = DECK[Math.floor(Math.random() * DECK.length)];
    $('gm-category').value = pick.c;
    $('gm-text').value = pick.q;
    $('gm-target').value = pick.t;
    $('gm-unit').value = pick.u;
    $('gm-step').value = pick.s;
    toast('Beispiel-Frage geladen.');
  });

  $('gm-start').addEventListener('click', () => {
    const text = $('gm-text').value.trim();
    if (!text) return toast('Die Frage darf nicht leer sein.', true);
    const target = Number($('gm-target').value);
    if (!Number.isFinite(target) || $('gm-target').value.trim() === '') {
      return toast('Bitte die richtige Zahl eintragen.', true);
    }
    socket.emit('startRound', {
      text,
      category: $('gm-category').value,
      target,
      unit: $('gm-unit').value,
      step: Number($('gm-step').value) || 1,
      seconds: Number($('gm-seconds').value),
    });
  });

  $('gm-close-bid').addEventListener('click', () => socket.emit('closeBidding'));
  $('gm-reveal').addEventListener('click', () => socket.emit('reveal'));
  $('gm-next').addEventListener('click', () => socket.emit('nextRound'));

  function renderGmPanel(isGm) {
    if (!isGm) return;
    const bidPhase = state.phase === 'bid';
    const answerPhase = state.phase === 'answer';
    $('gm-close-bid').disabled = !bidPhase;
    $('gm-reveal').disabled = !(bidPhase || answerPhase);
    $('gm-next').disabled = state.phase !== 'result';
    $('gm-start').disabled = !(state.phase === 'lobby' || state.phase === 'result');
  }

  /** Nur der Gamemaster sieht hier alle Schaetzungen samt Abweichung. */
  function renderGm(data) {
    const list = $('gm-answer-list');
    list.innerHTML = '';

    const done = data.answers.filter((a) => a.answer !== null).length;
    const pot = data.pot;
    const unit = data.unit ? ' ' + data.unit : '';
    const target = data.target === null || data.target === undefined ? null : fmt(data.target);

    const head = document.createElement('p');
    head.className = 'hint';
    head.textContent =
      `${done} von ${data.answers.length} haben geschaetzt - Pot: ${pot}` +
      (target !== null ? ` - richtige Zahl: ${target}${unit}` : ' - richtige Zahl: (noch nicht gesetzt)');
    list.appendChild(head);

    const sorted = data.answers.slice().sort((a, b) => {
      const da = a.distance === null ? Infinity : a.distance;
      const db = b.distance === null ? Infinity : b.distance;
      return da - db;
    });

    sorted.forEach((a, i) => {
      const row = document.createElement('div');
      const state_ = a.answer === null;
      row.className = 'answer-row' + (state_ ? '' : (a.handRank && a.handRank !== 'high' ? ' answer-row--ok' : ' answer-row--bad'));
      const dist = a.distance === null
        ? '-'
        : (a.distance === 0 ? 'exakt' : `${fmt(a.distance)}${unit} daneben`);
      row.innerHTML =
        `<span class="answer-row__rank">${state_ ? '-' : i + 1}</span>` +
        `<span class="answer-row__name">${esc(a.name)}</span>` +
        `<span class="answer-row__text">${state_ ? '' : fmt(a.answer) + unit + ' | ' + dist}</span>` +
        `<span class="answer-row__state">${state_ ? 'offen' : esc(handLabel(a.handRank))}</span>`;
      list.appendChild(row);
    });
  }

  function handLabel(key) {
    return state?.ranks?.find((r) => r.key === key)?.label || 'wartet';
  }

  function renderResult() {
    const card = $('result-card');
    const r = state.lastResult;
    if (!r || state.phase !== 'result') {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    const unit = r.question.unit ? ' ' + r.question.unit : '';
    $('result-title').textContent =
      `Runde ${r.roundNo} - Ziel: ${fmt(r.question.target)}${unit} - ` +
      `beste Hand: ${r.winnerName ?? '-'} - Pot: ${r.pot}`;
    const body = $('result-body');
    body.innerHTML = '';
    r.table.forEach((row) => {
      const hand = state.ranks.find((x) => x.key === row.handRank)?.label || '-';
      const dist = row.distance === null ? '-' : (row.distance === 0 ? 'exakt' : fmt(row.distance) + unit);
      const tr = document.createElement('tr');
      if (row.rank === 1) tr.className = 'is-winner';
      tr.innerHTML =
        `<td class="num">${row.rank}</td>` +
        `<td>${esc(row.name)}</td>` +
        `<td class="num">${fmt(row.answer)}</td>` +
        `<td class="num">${esc(dist)}</td>` +
        `<td>${esc(hand)}</td>` +
        `<td class="num">${row.bid}</td>` +
        `<td class="num ${row.gained >= 0 ? 'gain--up' : 'gain--down'}">${row.gained >= 0 ? '+' : ''}${row.gained}</td>` +
        `<td class="num">${row.money}</td>`;
      body.appendChild(tr);
    });
  }

  function renderPlayers() {
    const list = $('player-list');
    list.innerHTML = '';
    const sorted = [...state.players].sort((a, b) => b.money - a.money);
    sorted.forEach((p) => {
      const li = document.createElement('li');
      const bidHtml = p.madeBid
        ? `<span class="bid-bubble">${p.bid}</span>`
        : (state.phase === 'bid' ? '<span class="bid-bubble bid-bubble--out">-</span>' : '');
      li.innerHTML =
        `<span class="dot ${p.camera ? 'dot--on' : ''}"></span>` +
        `<span class="player__name">${p.id === state.gmId ? '<span class="crown">&#9819;</span> ' : ''}${esc(p.name)}</span>` +
        `<span class="player__flags"><span class="flag ${p.hasMouth ? 'is-on' : ''}">&#128172;</span><span class="flag ${p.camera ? 'is-on' : ''}">&#127909;</span></span>` +
        `${bidHtml}` +
        `<span class="player__money">${p.money}</span>`;
      list.appendChild(li);
    });
  }

  function renderLog() {
    const list = $('log-list');
    list.innerHTML = '';
    state.log.slice().reverse().forEach((entry) => {
      const li = document.createElement('li');
      li.textContent = entry.text;
      list.appendChild(li);
    });
  }

  /* --------------------------- Uhr/Timer --------------------------- */

  function startClock() {
    if (tick) clearInterval(tick);
    tick = setInterval(() => {
      if (!state) return;
      const d = state.question?.deadline;
      const el = $('timer');
      if (!d || !(state.phase === 'bid' || state.phase === 'answer')) {
        el.textContent = '';
        return;
      }
      const left = Math.max(0, Math.round((d - Date.now()) / 1000));
      el.textContent = left + ' s';
    }, 250);
  }

  /* ----------------------------- Kamera ---------------------------- */

  let localStream = null;

  async function startCamera() {
    try {
      localStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      });
    } catch (err) {
      toast('Kamera nicht freigegeben. Bitte im Browser erlauben und erneut versuchen.', true);
      return;
    }

    $('local-video').srcObject = localStream;
    $('local-placeholder').classList.add('hidden');
    $('cam-toggle').disabled = true;
    $('cam-stop').disabled = false;
    socket.emit('cam:state', { on: true });

    // Allen bekannten Peers den eigenen Stream anbieten.
    socket.emit('cam:join');
    state.players.filter((p) => p.id !== me.id).forEach((p) => {
      addTile(p.id, p.name, false);
      const pc = ensurePeer(p.id, true);
      localStream.getTracks().forEach((t) => {
        if (!pc.getSenders().find((s) => s.track === t)) pc.addTrack(t, localStream);
      });
    });
    // Der Neuling bietet aktiv an, damit auch stille Peers verbinden.
    state.players.filter((p) => p.id !== me.id).forEach((p) => makeOffer(p.id));
  }

  function stopCamera() {
    if (localStream) localStream.getTracks().forEach((t) => t.stop());
    localStream = null;
    $('local-video').srcObject = null;
    $('local-placeholder').classList.remove('hidden');
    $('cam-toggle').disabled = false;
    $('cam-stop').disabled = true;
    socket.emit('cam:state', { on: false });
    CAMS.forEach((pc) => pc.close());
    CAMS.clear();
    STREAMS.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    STREAMS.clear();
    document.querySelectorAll('.tile').forEach((t) => {
      if (t.dataset.id !== me.id) t.querySelector('video').srcObject = null;
    });
    syncTiles();
  }

  $('cam-toggle').addEventListener('click', startCamera);
  $('cam-stop').addEventListener('click', stopCamera);

  document.querySelectorAll('.emote').forEach((btn) => {
    btn.addEventListener('click', () => socket.emit('emote', { kind: btn.dataset.emote }));
  });

  /* -------------------------- WebRTC-Kern -------------------------- */

  function ensurePeer(peerId, initiator) {
    if (CAMS.has(peerId)) return CAMS.get(peerId);

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }],
    });

    pc.onicecandidate = (e) => {
      if (e.candidate) socket.emit('cam:signal', { to: peerId, signal: { candidate: e.candidate } });
    };

    pc.ontrack = (e) => {
      const stream = STREAMS.get(peerId) || new MediaStream();
      if (!stream.getTracks().find((t) => t.id === e.track.id)) stream.addTrack(e.track);
      STREAMS.set(peerId, stream);
      const tile = addTile(peerId, null, false);
      tile.querySelector('video').srcObject = stream;
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        CAMS.delete(peerId);
      }
    };

    CAMS.set(peerId, pc);
    return pc;
  }

  async function makeOffer(peerId) {
    const pc = ensurePeer(peerId, true);
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('cam:signal', { to: peerId, signal: { sdp: pc.localDescription } });
    } catch (err) {
      console.warn('Angebot fehlgeschlagen', err);
    }
  }

  /* ------------------------- Videokacheln -------------------------- */

  function addTile(id, name, isLocal) {
    let tile = document.querySelector(`.tile[data-id="${id}"]`);
    if (tile) {
      if (name) tile.querySelector('.tile__name').textContent = name;
      return tile;
    }
    tile = document.createElement('div');
    tile.className = 'tile';
    tile.dataset.id = id;
    tile.innerHTML =
      `<video autoplay playsinline ${isLocal ? 'muted' : ''}></video>` +
      `<div class="tile__off">kein Video</div>` +
      `<div class="tile__mouth"></div>` +
      `<div class="tile__label"><span class="tile__name">${esc(name || 'Spieler')}</span><span class="tile__money">0</span></div>`;
    $('video-grid').appendChild(tile);
    return tile;
  }

  function syncTiles() {
    if (!state) return;
    const grid = $('video-grid');
    const ids = new Set(state.players.map((p) => p.id));

    // Kacheln fuer Spieler entfernen, die nicht mehr da sind.
    [...grid.children].forEach((tile) => {
      if (!ids.has(tile.dataset.id)) tile.remove();
    });

    state.players.forEach((p) => {
      const isMe = p.id === me.id;
      addTile(p.id, p.name + (isMe ? ' (du)' : ''), isMe);
    });

    [...grid.children].forEach((tile) => {
      const p = state.players.find((x) => x.id === tile.dataset.id);
      if (!p) return;
      tile.querySelector('.tile__money').textContent = p.money;
      const off = tile.querySelector('.tile__off');
      const hasVideo = tile.querySelector('video').srcObject;
      off.style.display = hasVideo ? 'none' : 'grid';
      off.textContent = p.camera ? 'verbindet ...' : 'kein Video';
      tile.classList.toggle('tile--speaking', lastEmote.id === p.id && lastEmote.until > Date.now());
    });

    if (localStream) {
      const tile = document.querySelector(`.tile[data-id="${me.id}"]`);
      if (tile && !tile.querySelector('video').srcObject) {
        tile.querySelector('video').srcObject = localStream;
      }
    }
  }

  /* --------------------- Mund-Animation (Ergebnis) ------------------ */

  function ensureMouthLayer(playerId, kind) {
    const tile = document.querySelector(`.tile[data-id="${playerId}"]`);
    if (!tile) return;
    const layer = tile.querySelector('.tile__mouth');
    if (!kind) {
      layer.innerHTML = '';
      return;
    }
    const happy = kind === '2';
    const color = happy ? '#35c46a' : '#e8564f';
    const d = happy
      ? 'M50 118 C120 210 280 210 350 118 C300 260 100 260 50 118 Z'
      : 'M60 200 C130 140 270 140 340 200 C260 250 140 250 60 200 Z';
    layer.innerHTML =
      `<svg class="mouth-svg" viewBox="0 0 400 300" preserveAspectRatio="none">` +
      `<path d="${d}" fill="${color}" fill-opacity="0.78" stroke="${color}" stroke-width="6"/>` +
      `</svg>`;
  }

  /* ------------------------------ Start ---------------------------- */

  show('start');
  connect();
  window.addEventListener('beforeunload', () => {
    if (localStream) localStream.getTracks().forEach((t) => t.stop());
  });
})();
