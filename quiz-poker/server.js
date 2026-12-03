/**
 * Quiz Poker - Server
 *
 * Ein Node-Server, der die statischen Dateien ausliefert und fuer die
 * gesamte Spiellogik zustaendig ist (Raeume, Antworten, Gebote, Geld).
 * Sound-Only-Design: jeder Client schickt nur kleine JSON-Nachrichten,
 * die Webcam-Stroeme laufen direkt zwischen den Browsern (WebRTC).
 *
 * Start:  npm install  ->  npm start  ->  http://localhost:3000
 */

import express from 'express';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import crypto from 'node:crypto';
import { Server } from 'socket.io';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

/* ------------------------------------------------------------------ */
/* Spielkonstanten                                                     */
/* ------------------------------------------------------------------ */

const CONFIG = {
  startMoney: 1000,        // Startgeld pro Spieler
  smallBlind: 25,          // Minimum-Gebot
  bigBlind: 50,            // Standard-Gebot (Vorbelegung)
  correctBonus: 100,       // Praemie fuer die richtige Antwort
  maxPlayers: 12,          // Obergrenze pro Raum
};

// Handstufen: je besser die Hand, desto hoeher der Multiplikator auf den Pot.
const RANKS = [
  { key: 'high', label: 'High Card' },
  { key: 'pair', label: 'Pair' },
  { key: 'twopair', label: 'Two Pair' },
  { key: 'trips', label: 'Three of a Kind' },
  { key: 'straight', label: 'Straight' },
  { key: 'flush', label: 'Flush' },
  { key: 'full', label: 'Full House' },
  { key: 'quads', label: 'Four of a Kind' },
  { key: 'straightflush', label: 'Straight Flush' },
];

/* ------------------------------------------------------------------ */
/* Raeume                                                              */
/* ------------------------------------------------------------------ */

/** @type {Map<string, Room>} */
const rooms = new Map();

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function newId() {
  return crypto.randomBytes(9).toString('base64url');
}

function clean(text, max = 240) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

class Room {
  constructor(code) {
    this.code = code;
    this.gmId = null;
    this.players = new Map();     // id -> player
    this.phase = 'lobby';         // lobby | bid | reveal | answer | result
    this.question = null;
    this.roundNo = 0;
    this.answerDeadline = 0;
    this.timer = null;
    this.lastResult = null;
    this.log = [];
  }

  /* ------------------------- Serialisierung ------------------------ */

  /** Sicht, die jeder Spieler sehen darf (inkl. aller Geldbetraege). */
  publicState() {
    return {
      code: this.code,
      phase: this.phase,
      gmId: this.gmId,
      roundNo: this.roundNo,
      smallBlind: CONFIG.smallBlind,
      bigBlind: CONFIG.bigBlind,
      correctBonus: CONFIG.correctBonus,
      ranks: RANKS,
      question: this.question
        ? {
            text: this.question.text,
            category: this.question.category,
            unit: this.question.unit,
            deadline: this.answerDeadline || null,
            // Die Zielzahl wird erst in der Auswertung mitgeschickt.
            target: this.phase === 'reveal' || this.phase === 'result'
              ? this.question.target
              : null,
            step: this.question.step,
            margin: this.question.target !== null
              ? this.answerMargin(this.question.target)
              : null,
          }
        : null,
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        money: p.money,
        hasMouth: p.mouth !== null,
        answered: p.answer !== null,
        bid: p.bid,
        madeBid: p.bid !== null,
        handRank: p.handRank,
        gained: p.gained,
        camera: Boolean(p.camera),
        gm: p.id === this.gmId,
        connected: p.connected,
      })),
      lastResult: this.lastResult,
      log: this.log.slice(-8),
    };
  }

  /** Zusatzsicht nur fuer den Gamemaster: alle Antworten. */
  gmState() {
    return {
      // Der Gamemaster sieht alle Schaetzungen inklusive Abweichung.
      answers: this.ranked().map((p) => ({
        id: p.id,
        name: p.name,
        answer: p.answer,
        distance: p.distance === null ? null : Math.round(p.distance * 100) / 100,
        correct: p.correct,
        bid: p.bid,
        handRank: p.handRank,
        money: p.money,
        gained: p.gained,
      })),
      target: this.question ? this.question.target : null,
      unit: this.question ? this.question.unit : null,
      pot: this.currentPot(),
    };
  }

  /**
   * Abstand zur Zielzahl als "Anteil der Streuung": 1,0 ist ein typischer
   * Fehler, 0,0 ist ein Volltreffer. Damit wird die Handstufe unabhaengig
   * davon vergeben, wie gross die Zahlen in der Frage sind.
   */
  answerMargin(target) {
    const values = [...this.players.values()]
      .filter((p) => p.answer !== null)
      .map((p) => Math.abs(p.answer - target));
    if (values.length === 0) return 1;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    if (mean < 1e-9) return 1;
    return mean * 0.5;
  }

  /** Spieler nach Naehe zur Zielzahl sortiert (nur bei aktiver Frage sinnvoll). */
  ranked() {
    const list = [...this.players.values()];
    if (!this.question) return list;
    return list.sort((a, b) => {
      const da = a.answer === null ? Infinity : Math.abs(a.answer - this.question.target);
      const db = b.answer === null ? Infinity : Math.abs(b.answer - this.question.target);
      if (da !== db) return da - db;
      return a.name.localeCompare(b.name);
    });
  }

  broadcast() {
    const state = this.publicState();
    for (const p of this.players.values()) {
      if (!p.socket) continue;
      p.socket.emit('state', state);
      if (p.id === this.gmId && this.question) {
        p.socket.emit('gm', this.gmState());
      }
    }
  }

  say(text) {
    this.log.push({ t: Date.now(), text });
    if (this.log.length > 40) this.log.shift();
  }

  /* --------------------------- Spieler ---------------------------- */

  addPlayer(socket, name) {
    const existing = [...this.players.values()].find(
      (p) => p.name.toLowerCase() === name.toLowerCase(),
    );
    if (existing) {
      // Reconnect: gleicher Name, altes Konto zurueckholen.
      if (existing.socket) existing.socket.emit('kicked', 'Du hast dich in einem anderen Tab angemeldet.');
      existing.socket = socket;
      existing.connected = true;
      existing.camera = {};
      return existing;
    }
    if (this.gmId === null) {
      const gm = this.makePlayer(socket, name);
      this.gmId = gm.id;
      this.players.set(gm.id, gm);
      this.say(`${name} ist Gamemaster.`);
      return gm;
    }
    if (this.players.size >= CONFIG.maxPlayers) {
      throw new Error('Der Raum ist voll.');
    }
    const p = this.makePlayer(socket, name);
    this.players.set(p.id, p);
    this.say(`${name} ist dabei.`);
    return p;
  }

  makePlayer(socket, name) {
    return {
      id: newId(),
      name,
      socket,
      money: CONFIG.startMoney,
      answer: null,
      bid: null,
      correct: false,
      handRank: null,
      gained: 0,
      mouth: null,
      camera: {},
      connected: true,
    };
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    p.connected = false;
    p.socket = null;
    if (this.phase === 'lobby') {
      // In der Lobby fliegt ein getrennter Spieler raus, damit Plaetze frei werden.
      this.players.delete(id);
      if (this.gmId === id) {
        const next = [...this.players.values()][0];
        this.gmId = next ? next.id : null;
        if (next) this.say(`${next.name} uebernimmt die Rolle des Gamemasters.`);
      }
    } else {
      this.say(`${p.name} hat die Verbindung verloren.`);
    }
  }

  /** Alle Antworten da -> automatisch zur Reveal-Phase. */
  maybeFinishAnswers() {
    if (this.phase !== 'answer') return;
    const players = [...this.players.values()].filter((p) => p.connected || p.answer !== null);
    const waitingOn = players.filter((p) => p.answer === null);
    if (players.length > 0 && waitingOn.length === 0) this.startReveal();
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /* ---------------------------- Geld ------------------------------ */

  currentPot() {
    return [...this.players.values()].reduce((sum, p) => sum + (p.bid || 0), 0);
  }

  /* -------------------------- Spielphasen ------------------------- */

  startRound({ text, category, target, unit, step, answerSeconds }) {
    this.clearTimer();
    this.roundNo += 1;
    this.lastResult = null;
    this.question = {
      text: clean(text, 300),
      category: clean(category, 60) || 'Schaetzfrage',
      target,                          // die wahre Zahl, nur der GM kennt sie
      unit: clean(unit, 16) || '',
      step: step > 0 ? step : 1,       // Schrittweite fuer die Eingabe
    };
    this.answerDeadline = Date.now() + answerSeconds * 1000;
    for (const p of this.players.values()) {
      p.answer = null;
      p.bid = null;
      p.correct = false;
      p.handRank = null;
      p.gained = 0;
      p.mouth = null;
    }
    this.phase = 'bid';
    this.say(`Runde ${this.roundNo}: "${this.question.text}"`);
    this.timer = setTimeout(() => this.startAnswer(), 15000);
    this.broadcast();
  }

  startAnswer() {
    if (this.phase !== 'bid') return;
    this.clearTimer();
    this.phase = 'answer';
    this.answerDeadline = Date.now() + 30000;
    this.say('Phase 2: Antworten abgeben (30 s).');
    this.timer = setTimeout(() => this.startReveal(), 30000);
    this.broadcast();
  }

  placeBid(playerId, amount) {
    if (this.phase !== 'bid') throw new Error('Jetzt kann nicht geboten werden.');
    const p = this.players.get(playerId);
    if (!p) throw new Error('Spieler nicht gefunden.');
    const value = Math.floor(Number(amount));
    if (!Number.isFinite(value) || value < 0) throw new Error('Ungueltiges Gebot.');
    if (value > p.money) throw new Error('So viel Geld hast du nicht.');
    p.bid = value;
    this.broadcast();
  }

  /** Der Gamemaster schliesst die Bietrunde vorzeitig. */
  closeBidding() {
    if (this.phase !== 'bid') return;
    for (const p of this.players.values()) if (p.bid === null) p.bid = 0;
    this.startAnswer();
  }

  /** Eine Schaetzung abgeben. Die Auszahlung passiert erst am Ende der Phase. */
  submitAnswer(playerId, value) {
    if (this.phase !== 'answer') throw new Error('Schaetzungen sind gerade geschlossen.');
    const p = this.players.get(playerId);
    if (!p) throw new Error('Spieler nicht gefunden.');
    const num = Number(value);
    if (!Number.isFinite(num)) throw new Error('Bitte eine Zahl eingeben.');
    if (p.answer !== null) throw new Error('Du hast schon geschaetzt.');
    p.answer = Math.round(num * 100) / 100;
    p.correct = false;
    p.handRank = null;          // steht erst fest, wenn alle fertig sind
    p.distance = null;
    const pot = this.currentPot();
    this.say(`${p.name} hat eine Schaetzung abgegeben. Pot: ${pot}.`);
    this.broadcast();
    this.maybeFinishAnswers();
  }

  /**
   * Wertet alle Schaetzungen aus: der Naeheste gewinnt (beste Hand),
   * danach entscheidet das Gebot. Die Handstufe sinkt mit dem Abstand
   * zur Zielzahl.
   */
  settle() {
    const target = this.question.target;
    const margin = this.answerMargin(target);
    const list = [...this.players.values()].filter((p) => p.answer !== null);
    list.sort((a, b) => Math.abs(a.answer - target) - Math.abs(b.answer - target));

    let prevHand = -1;
    let rank = 0;
    list.forEach((p, i) => {
      const distance = Math.abs(p.answer - target);
      p.distance = distance;
      const closeness = Math.min(1, margin / (distance + margin));

      let hand = Math.min(RANKS.length - 1, Math.floor(closeness * RANKS.length));
      if (hand < 0) hand = 0;
      // Wer weiter vorn liegt, darf nie eine schlechtere Hand haben.
      if (hand > prevHand) { rank = i; prevHand = hand; }
      p.handIndex = Math.min(hand, RANKS.length - 1);
      p.rank = rank;
      p.correct = p.handIndex >= 5;                 // Straße oder besser
      if (i === 0) p.correct = true;                // der Naeheste gewinnt immer
      p.handRank = RANKS[p.handIndex].key;
    });

    // Auszahlung
    let pot = 0;
    for (const p of this.players.values()) {
      const stake = p.bid || 0;
      pot += stake;
      if (p.answer === null) {                      // nicht mitgespielt
        p.gained = 0;
        p.handRank = RANKS[0].key;
        p.handIndex = 0;
      } else if (p.handIndex >= 5) {
        // Gute Hand: Einsatz zurueck + Praemie x Handstufe.
        const payout = stake + CONFIG.correctBonus * (p.handIndex + 1);
        p.gained = payout - stake;
        p.money = Math.max(0, p.money - stake + payout);
      } else {
        // Schwache Hand: der Einsatz geht in den Pot.
        p.gained = -stake;
        p.money = Math.max(0, p.money - stake);
      }
      p.mouth = p.handIndex >= 5 ? 2 : 1;
    }

    const winner = list[0];
    this.settled = true;
    if (winner) {
      this.say(
        `${winner.name} liegt am naechsten an ${target}${this.question.unit ? ' ' + this.question.unit : ''} ` +
        `und hat die beste Hand (${RANKS[winner.handIndex].label}). Pot: ${pot}.`,
      );
    } else {
      this.say(`Niemand hat geschaetzt. Pot: ${pot}.`);
    }
  }

  startReveal() {
    if (this.phase !== 'answer') return;
    this.clearTimer();
    this.phase = 'reveal';
    // Alle offenen Schaetzungen auf 0 setzen, dann auswerten.
    for (const p of this.players.values()) {
      if (p.answer === null) p.answer = 0;
    }
    for (const p of this.players.values()) {
      if (p.bid === null) p.bid = 0;
    }
    this.settle();
    this.say('Zielzahl und Handstaerken liegen offen.');
    this.timer = setTimeout(() => this.startResult(), 4500);
    this.broadcast();
  }

  startResult() {
    this.clearTimer();
    this.phase = 'result';
    const ranked = this.ranked();
    const table = ranked.map((p, i) => ({
      id: p.id,
      name: p.name,
      answer: p.answer,
      distance: p.distance === null ? null : Math.round(p.distance * 100) / 100,
      rank: i + 1,
      bid: p.bid || 0,
      handRank: p.handRank,
      handIndex: p.handIndex ?? 0,
      gained: p.gained,
      money: p.money,
    }));
    const pot = table.reduce((s, r) => s + r.bid, 0);
    const richest = table.slice().sort((a, b) => b.money - a.money)[0] || null;
    this.lastResult = {
      roundNo: this.roundNo,
      pot,
      question: this.question,
      table,
      winnerName: table[0] ? table[0].name : null,
      richestName: richest ? richest.name : null,
    };
    this.say(`Runde ${this.roundNo} beendet. Pot: ${pot}.`);
    this.broadcast();
  }

  /* ------------------------- Sofort-Nachrichten ------------------- */

  toast(playerId, text) {
    const p = this.players.get(playerId);
    if (p && p.socket) p.socket.emit('toast', text);
  }

  emote(playerId, kind) {
    const p = this.players.get(playerId);
    if (!p) return;
    p.mouth = kind;
    for (const other of this.players.values()) {
      if (other.socket) {
        other.socket.emit('emote', { id: p.id, kind });
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Socket-Verbindungen                                                 */
/* ------------------------------------------------------------------ */

io.on('connection', (socket) => {
  let room = null;
  let me = null;

  const need = (fn) => {
    try {
      fn();
    } catch (err) {
      socket.emit('toast', err.message || 'Das hat nicht geklappt.');
    }
  };

  socket.on('create', ({ name }, ack) => {
    need(() => {
      const nickname = clean(name, 24);
      if (!nickname) throw new Error('Bitte einen Namen angeben.');
      if (room) throw new Error('Du bist schon in einem Raum.');
      room = new Room(newCode());
      rooms.set(room.code, room);
      me = room.addPlayer(socket, nickname);
      socket.join(room.code);
      if (typeof ack === 'function') ack({ ok: true, code: room.code, id: me.id });
      room.broadcast();
    });
  });

  socket.on('join', ({ code, name }, ack) => {
    need(() => {
      const nickname = clean(name, 24);
      const roomCode = clean(code, 4).toUpperCase();
      if (!nickname) throw new Error('Bitte einen Namen angeben.');
      const target = rooms.get(roomCode);
      if (!target) throw new Error('Diesen Raum gibt es nicht.');
      if (room) throw new Error('Du bist schon in einem Raum.');
      room = target;
      me = room.addPlayer(socket, nickname);
      socket.join(room.code);
      if (typeof ack === 'function') ack({ ok: true, code: room.code, id: me.id });
      room.broadcast();
    });
  });

  socket.on('startRound', (payload) => {
    need(() => {
      if (!room || !me) throw new Error('Nicht im Raum.');
      if (me.id !== room.gmId) throw new Error('Nur der Gamemaster startet Runden.');
      const text = clean(payload?.text, 300);
      if (!text) throw new Error('Die Frage darf nicht leer sein.');
      const target = Number(payload?.target);
      if (!Number.isFinite(target)) throw new Error('Bitte die richtige Zahl eintragen.');
      const step = Number(payload?.step) > 0 ? Number(payload.step) : 1;
      const seconds = Math.min(60, Math.max(5, Math.floor(Number(payload?.seconds) || 30)));
      room.startRound({
        text,
        category: payload?.category,
        target,
        unit: payload?.unit,
        step,
        answerSeconds: seconds,
      });
    });
  });

  socket.on('startAnswer', () => {
    need(() => {
      if (!room || !me || me.id !== room.gmId) throw new Error('Nur der Gamemaster.');
      room.startAnswer();
    });
  });

  socket.on('closeBidding', () => {
    need(() => {
      if (!room || !me || me.id !== room.gmId) throw new Error('Nur der Gamemaster.');
      room.closeBidding();
    });
  });

  socket.on('bid', ({ amount }) => {
    need(() => {
      if (!room || !me) throw new Error('Nicht im Raum.');
      room.placeBid(me.id, amount);
    });
  });

  socket.on('answer', ({ value }) => {
    need(() => {
      if (!room || !me) throw new Error('Nicht im Raum.');
      room.submitAnswer(me.id, value);
    });
  });

  socket.on('reveal', () => {
    need(() => {
      if (!room || !me || me.id !== room.gmId) throw new Error('Nur der Gamemaster.');
      room.startReveal();
    });
  });

  socket.on('nextRound', () => {
    need(() => {
      if (!room || !me || me.id !== room.gmId) throw new Error('Nur der Gamemaster.');
      if (room.phase !== 'result') throw new Error('Es laeuft noch eine Runde.');
      room.phase = 'lobby';
      room.question = null;
      room.broadcast();
    });
  });

  socket.on('emote', ({ kind }) => {
    if (!room || !me) return;
    const safe = ['1', '2', '3', '4'].includes(String(kind)) ? String(kind) : null;
    if (safe) room.emote(me.id, safe);
  });

  /* --------------------- Eingebaute Fragenliste ------------------- */

  socket.on('loadDeck', () => {
    need(() => {
      if (!room || !me || me.id !== room.gmId) throw new Error('Nur der Gamemaster.');
      room.broadcast();
    });
  });

  /* ------------------------ WebRTC-Signalisierung ----------------- */

  socket.on('cam:join', () => {
    if (!room || !me) return;
    // Allen anderen sagen, dass hier ein neuer Videopfad gebraucht wird.
    socket.to(room.code).emit('cam:new', { id: me.id, name: me.name });
  });

  socket.on('cam:signal', ({ to, signal }) => {
    if (!room || !me) return;
    const target = room.players.get(to);
    if (!target || !target.socket) return;
    target.socket.emit('cam:signal', { from: me.id, name: me.name, signal });
  });

  socket.on('cam:state', ({ on }) => {
    if (!room || !me) return;
    me.camera = on ? { muted: false } : {};
    room.broadcast();
  });

  socket.on('disconnect', () => {
    if (room && me) room.removePlayer(me.id);
    if (room) room.broadcast();
    if (room && room.players.size === 0) rooms.delete(room.code);
    room = null;
    me = null;
  });
});

/* ------------------------------------------------------------------ */

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`Quiz Poker laeuft auf Port ${PORT}`);
  if (!process.env.PORT) console.log(`Lokal im Browser: http://localhost:${PORT}`);
});
