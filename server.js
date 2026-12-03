/**
 * Quiz Poker - Server
 *
 * Ablauf einer Runde:
 *   lobby -> bet    Small/Big Blind, dann Bietrunde wie beim Poker
 *          -> answer Schaetzungen (geheim, nur der Gamemaster sieht sie)
 *          -> showdown Aufdecken und Auszahlung
 *          -> result Ergebnistabelle
 *
 * Bilder statt Kamera: jeder Spieler laedt ein Profilbild hoch (max. 400 KB),
 * das der Server als Data-URL im Raum haelt und allen zeigt.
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
const io = new Server(httpServer, { cors: { origin: '*' }, maxHttpBufferSize: 1e6 });

app.use(express.static(path.join(__dirname, 'public')));

/* ------------------------------------------------------------------ */
/* Konstanten                                                          */
/* ------------------------------------------------------------------ */

const CONFIG = {
  startMoney: 1000,
  correctBonus: 100,      // Praemie fuer eine gute Hand (Straight oder besser)
  maxPlayers: 10,
  defaultSmallBlind: 25,
  defaultBigBlind: 50,
  blindTimer: 25,         // Sekunden fuer eine Entscheidung, wenn eine Zeit gesetzt ist
  maxImageBytes: 400 * 1024,
};

// Handstufen: der Wert aus der Naehe zur Zielzahl bestimmt das Blatt.
const RANKS = [
  { key: 'high', label: 'High Card', win: false },
  { key: 'pair', label: 'Pair', win: false },
  { key: 'twopair', label: 'Two Pair', win: false },
  { key: 'trips', label: 'Three of a Kind', win: false },
  { key: 'straight', label: 'Straight', win: true },
  { key: 'flush', label: 'Flush', win: true },
  { key: 'full', label: 'Full House', win: true },
  { key: 'quads', label: 'Four of a Kind', win: true },
  { key: 'straightflush', label: 'Straight Flush', win: true },
];

const ACTIONS = { FOLD: 'fold', CHECK: 'check', CALL: 'call', RAISE: 'raise', ALLIN: 'allin' };

/* ------------------------------------------------------------------ */
/* Hilfsfunktionen                                                     */
/* ------------------------------------------------------------------ */

const rooms = new Map();
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
  } while (rooms.has(code));
  return code;
}

const newId = () => crypto.randomBytes(9).toString('base64url');
const clean = (t, max = 240) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const money = (n) => Math.max(0, Math.round(Number(n) || 0));

/* ------------------------------------------------------------------ */
/* Raum                                                                */
/* ------------------------------------------------------------------ */

class Room {
  constructor(code) {
    this.code = code;
    this.gmId = null;
    this.players = new Map();      // id -> player, Reihenfolge = Sitzreihenfolge
    this.phase = 'lobby';          // lobby | bet | answer | showdown | result
    this.question = null;
    this.roundNo = 0;
    this.timer = null;
    this.deadline = null;
    this.log = [];

    // Poker-Runde
    this.startMoney = CONFIG.startMoney;   // vom Gamemaster einstellbar
    this.smallBlind = CONFIG.defaultSmallBlind;
    this.bigBlind = CONFIG.defaultBigBlind;
    this.dealerId = null;          // Button: der Gamemaster, sonst rotierend
    this.sbId = null;              // Small Blind
    this.bbId = null;              // Big Blind
    this.currentBet = 0;           // derzeit hoechster Einsatz in dieser Runde
    this.minRaise = CONFIG.defaultBigBlind;
    this.turnId = null;
    this.needsAction = new Set();
    this.streetPot = 0;            // Geld, das im Topf schon festliegt
    this.settled = false;
    this.result = null;
  }

  /* ------------------------- Serialisierung ------------------------ */

  publicState() {
    const visible = this.phase === 'showdown' || this.phase === 'result';
    return {
      code: this.code,
      phase: this.phase,
      gmId: this.gmId,
      roundNo: this.roundNo,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      gmName: this.nameOf(this.gmId),
      startMoney: this.startMoney,
      correctBonus: CONFIG.correctBonus,
      ranks: RANKS.map((r) => ({ key: r.key, label: r.label })),
      question: this.question
        ? {
            text: this.question.text,
            category: this.question.category,
            unit: this.question.unit,
            target: visible ? this.question.target : null,
            step: this.question.step,
            deadline: this.deadline,
          }
        : null,
      betting: {
        currentBet: this.currentBet,
        minRaise: this.minRaise,
        turnId: this.turnId,
        turnName: this.nameOf(this.turnId),
        pot: this.totalPot(),
        dealerId: this.dealerId,
        dealerName: this.nameOf(this.dealerId),
        smallBlindId: this.sbId,
        bigBlindId: this.bbId,
        inHand: this.inHand().map((p) => p.id),
        needsAction: [...this.needsAction],
        alive: this.alive().map((p) => p.id),
      },
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        image: p.image,
        money: p.money,
        role: p.id === this.sbId ? 'small'
          : p.id === this.bbId ? 'big'
          : null,
        committed: p.committed,      // was gerade in dieser Bietrunde liegt
        totalCommitted: p.totalCommitted,
        hasAnswer: p.answer !== null,
        folded: p.folded,
        inRound: p.inRound,
        sittingOut: !p.inRound && p.id !== this.gmId,
        inHand: !p.folded && p.answer !== null,
        lastAction: p.lastAction,
        handRank: visible ? p.handRank : null,
        distance: visible ? p.distance : null,
        gained: p.gained,
        gm: p.id === this.gmId,
        connected: p.connected,
      })),
      result: visible ? this.buildResult() : null,
      log: this.log.slice(-10),
    };
  }

  /** Zusatzsicht nur fuer den Gamemaster: Zielzahl und alle Schaetzungen. */
  gmState() {
    return {
      target: this.question ? this.question.target : null,
      unit: this.question ? this.question.unit : null,
      pot: this.totalPot(),
      answers: this.ranked().map((p) => ({
        id: p.id,
        name: p.name,
        answer: p.answer,
        distance: p.distance === null ? null : Math.round(p.distance * 100) / 100,
        handRank: p.handRank,
        folded: p.folded,
        money: p.money,
      })),
    };
  }

  broadcast() {
    const state = this.publicState();
    for (const p of this.players.values()) {
      if (!p.socket) continue;
      p.socket.emit('state', state);
      if (p.id === this.gmId && this.question && this.phase !== 'lobby') {
        p.socket.emit('gm', this.gmState());
      }
    }
  }

  say(text) {
    this.log.push({ t: Date.now(), text });
    if (this.log.length > 60) this.log.shift();
  }

  nameOf(id) {
    const p = this.players.get(id);
    return p ? p.name : null;
  }

  /* --------------------------- Spieler ---------------------------- */

  makePlayer(socket, name) {
    return {
      id: newId(),
      name,
      socket,
      money: this.startMoney,
      image: null,
      answer: null,
      correct: false,
      handRank: null,
      handIndex: 0,
      distance: null,
      gained: 0,
      committed: 0,          // in der laufenden Bietrunde
      totalCommitted: 0,     // in der ganzen Runde
      folded: false,
      inRound: false,        // spielt in der laufenden Runde mit
      lastAction: null,
      connected: true,
    };
  }

  addPlayer(socket, name) {
    const existing = [...this.players.values()].find(
      (p) => p.name.toLowerCase() === name.toLowerCase(),
    );
    if (existing) {
      if (existing.socket) existing.socket.emit('kicked', 'Du bist in einem anderen Tab angemeldet.');
      existing.socket = socket;
      existing.connected = true;
      return existing;
    }
    if (this.gmId === null) {
      const gm = this.makePlayer(socket, name);
      this.gmId = gm.id;
      this.players.set(gm.id, gm);
      this.say(`${name} ist Gamemaster.`);
      return gm;
    }
    if (this.players.size >= CONFIG.maxPlayers) throw new Error('Der Raum ist voll.');
    const p = this.makePlayer(socket, name);
    this.players.set(p.id, p);
    this.say(`${name} ist dabei.`);
    return p;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    p.connected = false;
    p.socket = null;
    if (this.phase === 'lobby') {
      this.players.delete(id);
      if (this.gmId === id) {
        const next = [...this.players.values()][0];
        this.gmId = next ? next.id : null;
        if (next) this.say(`${next.name} ist jetzt Gamemaster.`);
      }
    } else {
      this.say(`${p.name} hat die Verbindung verloren.`);
      if (this.turnId === id) this.nextTurn();
    }
  }

  /* ------------------------- Spielerauswahl ----------------------- */

  /** Alle, die am Tisch sitzen - ohne den Gamemaster (auch ohne Geld). */
  seated() {
    return [...this.players.values()].filter((p) => p.id !== this.gmId);
  }

  /**
   * Wer in dieser Runde mitspielt: am Tisch und mit Geld.
   * Wer kein Geld mehr hat, sitzt am Rand und schaut zu.
   */
  playing() {
    return this.seated().filter((p) => p.money > 0 || p.inRound);
  }

  /** Gamemaster, falls er noch im Raum ist. */
  gm() {
    return this.gmId ? this.players.get(this.gmId) || null : null;
  }

  inHand() {
    return this.playing().filter((p) => !p.folded && p.answer !== null);
  }

  alive() {
    return this.playing().filter((p) => !p.folded);
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.deadline = null;
  }

  totalPot() {
    return this.seated().reduce((sum, p) => sum + p.totalCommitted, 0);
  }

  /* --------------------------- Geldverwaltung --------------------- */

  /** Einmal vor dem Spiel: Startgeld fuer alle festlegen. */
  setStartMoney(amount) {
    const value = money(amount);
    if (value <= 0) throw new Error('Das Startgeld muss groesser als 0 sein.');
    this.startMoney = value;
    for (const p of this.seated()) p.money = value;
    this.say(`Startgeld auf ${value} gesetzt.`);
    this.broadcast();
  }

  /** Einzelnes Konto anpassen, falls etwas schiefgelaufen ist. */
  setPlayerMoney(playerId, amount) {
    const p = this.players.get(playerId);
    if (!p) throw new Error('Spieler nicht gefunden.');
    const value = Math.max(0, money(amount));
    const wasOut = p.money === 0 && value > 0;
    p.money = value;
    this.say(wasOut
      ? `${p.name} hat ${value} Geld bekommen und spielt wieder mit.`
      : `${p.name} hat jetzt ${value} Geld.`);
    this.broadcast();
  }

  /* ---------------------------- Runde ----------------------------- */

  startRound({ text, category, target, unit, step, answerSeconds, smallBlind }) {
    this.clearTimer();
    this.roundNo += 1;
    this.result = null;
    this.settled = false;

    if (smallBlind > 0) this.smallBlind = money(smallBlind);
    this.bigBlind = Math.max(this.smallBlind, Math.round(this.smallBlind * 2));

    this.question = {
      text: clean(text, 300),
      category: clean(category, 60) || 'Schaetzfrage',
      target,
      unit: clean(unit, 16) || '',
      step: step > 0 ? step : 1,
    };
    this.answerSeconds = Math.max(0, Math.floor(answerSeconds) || 0);

    const participants = this.playing();
    for (const p of this.seated()) {
      p.inRound = participants.includes(p);
      p.answer = null;
      p.correct = false;
      p.handRank = null;
      p.handIndex = 0;
      p.distance = null;
      p.gained = 0;
      p.committed = 0;
      p.totalCommitted = 0;
      p.folded = false;
      p.lastAction = null;
    }

    if (this.playing().length === 0) {
      this.phase = 'lobby';
      throw new Error('Kein Spieler mit Geld am Tisch - bitte erst Geld verteilen.');
    }
    // Erst antworten, danach wird geboten.
    this.phase = 'answer';
    this.say(`Runde ${this.roundNo}: ${this.question.text}`);
    this.watchAnswers();
    this.broadcast();
  }

  /** Zeitlimit fuer die Schaetzphase, falls der Gamemaster eines gesetzt hat. */
  watchAnswers() {
    this.clearTimer();
    if (this.answerSeconds > 0) {
      this.deadline = Date.now() + this.answerSeconds * 1000;
      this.timer = setTimeout(() => {
        this.say('Zeit abgelaufen - wer nicht geschaetzt hat, zaehlt 0.');
        this.startBetting();
      }, this.answerSeconds * 1000);
    } else {
      this.deadline = null;
      this.timer = null;
    }
  }

  /** Setzt Dealer, Small und Big Blind und bestimmt, wer zuerst dran ist. */
  payBlinds() {
    const list = this.playing();
    this.sbId = null;
    this.bbId = null;
    if (list.length === 0) { this.dealerId = null; return; }

    // Der Button wandert jede Runde einen Platz weiter.
    const previous = this.dealerId ? list.findIndex((p) => p.id === this.dealerId) : -1;
    const dealerIndex = (previous + 1) % list.length;
    this.dealerId = list[dealerIndex].id;

    if (list.length < 2) {
      // Alleinspieler: ein Blindsatz genuegt.
      this.currentBet = Math.min(this.smallBlind, list[0].money);
      this.commit(list[0], this.currentBet);
      list[0].lastAction = 'Blind';
      this.minRaise = this.bigBlind;
      this.turnId = null;
      this.needsAction = new Set();
      return;
    }

    const sb = list[(dealerIndex + 1) % list.length];
    const bb = list[(dealerIndex + 2) % list.length];
    this.sbId = sb.id;
    this.bbId = bb.id;

    const sbAmount = Math.min(this.smallBlind, sb.money);
    const bbAmount = Math.min(this.bigBlind, bb.money);
    this.commit(sb, sbAmount);
    this.commit(bb, bbAmount);
    sb.lastAction = 'Small Blind';
    bb.lastAction = 'Big Blind';

    this.currentBet = Math.max(sbAmount, bbAmount);
    this.minRaise = this.bigBlind;

    // Erste Entscheidung liegt beim Spieler nach dem Big Blind.
    this.needsAction = new Set(list.map((p) => p.id));
    this.needsAction.delete(sb.id);       // der Small Blind hat noch nicht gehandelt
    const firstIndex = list.length >= 3
      ? (dealerIndex + 3) % list.length
      : list.indexOf(bb);
    this.needsAction.add(sb.id);
    this.needsAction.delete(list[firstIndex].id);
    this.turnId = list[firstIndex].id;
    this.say(`${sb.name} zahlt Small Blind (${sbAmount}), ${bb.name} zahlt Big Blind (${bbAmount}).`);
  }

  commit(player, amount) {
    const value = Math.min(money(amount), player.money);
    player.money -= value;
    player.committed += value;
    player.totalCommitted += value;
    return value;
  }

  /** Zeitlimit fuer die Bietrunde, falls der Gamemaster eines gesetzt hat. */
  armBlindTimer() {
    this.clearTimer();
    if (this.answerSeconds <= 0) return;
    this.deadline = Date.now() + this.answerSeconds * 1000;
    this.timer = setTimeout(() => {
      const p = this.players.get(this.turnId);
      if (p) this.act(p.id, ACTIONS.FOLD);
      this.say('Zeit abgelaufen - der Spieler am Zug ist ausgestiegen.');
      this.broadcast();
    }, this.answerSeconds * 1000);
  }

  /** Eine Aktion eines Spielers: fold, check, call oder raise. */
  act(playerId, action, raiseTo) {
    if (this.phase !== 'bet') throw new Error('Jetzt wird nicht geboten.');
    const p = this.players.get(playerId);
    if (!p) throw new Error('Spieler nicht gefunden.');
    if (this.turnId !== playerId) throw new Error('Du bist nicht am Zug.');
    if (p.folded) throw new Error('Du bist schon ausgestiegen.');

    const toCall = Math.max(0, this.currentBet - p.committed);

    switch (action) {
      case ACTIONS.FOLD:
        p.folded = true;
        p.lastAction = 'ausgestiegen';
        break;
      case ACTIONS.CHECK:
        if (toCall > 0) throw new Error(`Du musst ${toCall} mitgehen oder aussteigen.`);
        p.lastAction = 'gecheckt';
        break;
      case ACTIONS.CALL: {
        if (toCall <= 0) throw new Error('Es gibt nichts mitzugehen.');
        const paid = this.commit(p, toCall);
        p.lastAction = paid < toCall ? `All-in ${paid}` : `mitgegangen ${paid}`;
        break;
      }
      case ACTIONS.ALLIN: {
        if (p.money <= 0) throw new Error('Du hast kein Geld mehr.');
        const all = p.money;
        const total = p.committed + all;
        this.commit(p, all);
        if (total > this.currentBet) {
          this.minRaise = Math.max(this.minRaise, total - this.currentBet);
          this.currentBet = total;
          for (const other of this.alive()) {
            if (other.id !== p.id) this.needsAction.add(other.id);
          }
          p.lastAction = `All-in ${total}`;
        } else {
          p.lastAction = `All-in ${total}`;
        }
        break;
      }
      case ACTIONS.RAISE: {
        const target = money(raiseTo);
        const minimum = this.currentBet + this.minRaise;
        if (target < minimum) throw new Error(`Mindestens ${minimum} - der Mindest-Erhoehungsschritt ist ${this.minRaise}.`);
        if (target > p.committed + p.money) throw new Error('So viel Geld hast du nicht.');
        const needed = target - p.committed;
        this.commit(p, needed);
        if (target > this.currentBet) this.minRaise = target - this.currentBet;
        this.currentBet = target;
        p.lastAction = `erhoeht auf ${target}`;
        // Nach einer Erhoehung sind alle anderen wieder dran.
        for (const other of this.alive()) {
          if (other.id !== p.id) this.needsAction.add(other.id);
        }
        break;
      }
      default:
        throw new Error('Unbekannte Aktion.');
    }

    this.needsAction.delete(p.id);
    this.say(`${p.name} ${p.lastAction}.`);
    this.nextTurn();
    this.broadcast();
  }

  nextTurn() {
    const alive = this.alive();

    // Nur einer uebrig: er gewinnt sofort.
    if (alive.length <= 1) return this.endBetting(alive[0] || null);

    // Alle anderen haben bezahlt oder sind raus.
    const pending = alive.filter((p) => this.needsAction.has(p.id));
    const canPay = pending.filter((p) => p.money > 0);
    if (canPay.length === 0) return this.endBetting(null);

    const order = this.seated();
    let index = order.findIndex((p) => p.id === this.turnId);
    for (let i = 1; i <= order.length; i += 1) {
      const candidate = order[(index + i) % order.length];
      if (this.needsAction.has(candidate.id) && candidate.money > 0) {
        this.turnId = candidate.id;
        this.armBlindTimer();
        return;
      }
    }
    this.endBetting(null);
  }

  endBetting(singleWinner) {
    this.clearTimer();
    this.turnId = null;
    this.needsAction = new Set();
    for (const p of this.alive()) if (p.lastAction === null) p.lastAction = 'gecheckt';
    this.say('Bietrunde beendet - aufdecken.');
    if (singleWinner) this.say(`${singleWinner.name} hat alle anderen zum Aussteigen gebracht.`);
    this.startShowdown();
  }

  /** Gamemaster beendet die Bietrunde vorzeitig. */
  closeBetting() {
    if (this.phase !== 'bet') return;
    for (const p of this.seated()) {
      if (p.committed < this.currentBet && !p.folded) {
        const paid = this.commit(p, this.currentBet - p.committed);
        if (paid > 0) p.lastAction = `mitgegangen ${paid}`;
      }
      if (p.lastAction === null) p.lastAction = p.folded ? 'ausgestiegen' : 'gecheckt';
    }
    this.endBetting(null);
  }

  /* --------------------------- Schaetzen -------------------------- */

  submitAnswer(playerId, value) {
    if (this.phase !== 'answer') throw new Error('Schaetzungen sind gerade geschlossen.');
    const p = this.players.get(playerId);
    if (!p) throw new Error('Spieler nicht gefunden.');
    if (p.folded) throw new Error('Du bist in dieser Runde ausgestiegen.');
    if (p.answer !== null) throw new Error('Du hast schon geschaetzt.');
    const num = Number(value);
    if (!Number.isFinite(num)) throw new Error('Bitte eine Zahl eingeben.');
    p.answer = Math.round(num * 100) / 100;
    this.say(`${p.name} hat geschaetzt.`);

    if (this.alive().every((x) => x.answer !== null)) {
      this.say('Alle haben geschaetzt - jetzt wird geboten.');
      this.startBetting();
    } else {
      this.broadcast();
    }
  }

  /* --------------------------- Bietrunde -------------------------- */

  /** Nach dem Schaetzen: Blinds zahlen und die Bietrunde eroeffnen. */
  startBetting() {
    if (this.phase !== 'answer') return;
    this.clearTimer();
    this.phase = 'bet';
    this.payBlinds();
    this.say(
      `Bietrunde: ${this.nameOf(this.sbId) || '-'} Small Blind, ${this.nameOf(this.bbId) || '-'} Big Blind.`,
    );
    this.broadcast();
    this.armBlindTimer();
  }

  startShowdown() {
    if (this.phase !== 'bet') return;
    this.clearTimer();
    this.phase = 'showdown';
    // Offene Schaetzungen zaehlen als 0 - wer nicht antwortet, verliert.
    for (const p of this.alive()) if (p.answer === null) p.answer = 0;
    this.settle();
    this.say('Aufdecken!');
    this.broadcast();
    this.timer = setTimeout(() => this.startResult(), 5000);
  }

  startResult() {
    this.clearTimer();
    this.phase = 'result';
    this.broadcast();
  }

  /* ------------------------ Hand + Auszahlung ---------------------- */

  answerMargin(target) {
    const values = this.alive()
      .filter((p) => p.answer !== null)
      .map((p) => Math.abs(p.answer - target));
    if (values.length === 0) return 1;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    return mean < 1e-9 ? 1 : mean * 0.5;
  }

  ranked() {
    const list = this.seated();
    if (!this.question) return list;
    return list.slice().sort((a, b) => {
      const da = a.answer === null ? Infinity : Math.abs(a.answer - this.question.target);
      const db = b.answer === null ? Infinity : Math.abs(b.answer - this.question.target);
      return da - db;
    });
  }

  settle() {
    if (this.settled) return;
    this.settled = true;
    const target = this.question.target;
    const margin = this.answerMargin(target);
    const contenders = this.alive().filter((p) => p.answer !== null);
    contenders.sort((a, b) => Math.abs(a.answer - target) - Math.abs(b.answer - target));

    // Handstufe aus der Naehe zur Zielzahl
    let prevHand = -1;
    let rank = 0;
    contenders.forEach((p, i) => {
      p.distance = Math.abs(p.answer - target);
      const closeness = Math.min(1, margin / (p.distance + margin));
      let hand = Math.min(RANKS.length - 1, Math.floor(closeness * RANKS.length));
      if (hand < 0) hand = 0;
      if (hand > prevHand) { rank = i; prevHand = hand; }
      p.handIndex = hand;
      p.rank = rank;
      p.handRank = RANKS[hand].key;
      p.correct = hand >= 4;
    });

    // Gewinner: bei einem Uebrigen der Uebrige, sonst die beste Hand
    // (bei Gleichstand die geringere Abweichung).
    let winner = null;
    if (contenders.length === 1) {
      winner = contenders[0];
    } else if (contenders.length > 1) {
      const best = Math.max(...contenders.map((p) => p.handIndex));
      const top = contenders.filter((p) => p.handIndex === best);
      winner = top.sort((a, b) => a.distance - b.distance)[0];
    } else {
      winner = null;
    }

    // Auszahlung: der Gewinner nimmt den ganzen Pot.
    const pot = this.totalPot();
    for (const p of this.seated()) {
      const stake = p.totalCommitted;
      if (p === winner) {
        const bonus = RANKS[p.handIndex] && RANKS[p.handIndex].win ? CONFIG.correctBonus * (p.handIndex + 1) : 0;
        p.money += pot + bonus;
        p.gained = pot + bonus - stake;
      } else {
        p.gained = p.folded ? -stake : -stake;
        p.gained = -stake;
      }
    }

    if (winner) {
      const unit = this.question.unit ? ' ' + this.question.unit : '';
      this.say(
        `${winner.name} gewinnt ${pot} aus dem Pot` +
        (RANKS[winner.handIndex].win
          ? ` und kassiert die Praemie fuer ${RANKS[winner.handIndex].label}`
          : ` (Naehe: ${Math.round(winner.distance * 100) / 100}${unit} daneben)`) +
        '.',
      );
    } else {
      this.say('Niemand hat geschaetzt - der Pot bleibt liegen.');
    }
  }

  buildResult() {
    const ranked = this.ranked();
    const pot = this.totalPot();
    const winner = ranked.find((p) => p.gained > 0 && !p.folded) || null;
    return {
      roundNo: this.roundNo,
      pot,
      target: this.question ? this.question.target : null,
      unit: this.question ? this.question.unit : '',
      winnerName: winner ? winner.name : null,
      table: ranked.map((p, i) => ({
        id: p.id,
        name: p.name,
        rank: i + 1,
        answer: p.answer,
        distance: p.distance === null ? null : Math.round(p.distance * 100) / 100,
        folded: p.folded,
        handRank: p.handRank,
        handIndex: p.handIndex,
        committed: p.totalCommitted,
        gained: p.gained,
        money: p.money,
      })),
    };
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
      if (!nickname) throw new Error('Bitte einen Namen angeben.');
      const target = rooms.get(clean(code, 4).toUpperCase());
      if (!target) throw new Error('Diesen Raum gibt es nicht.');
      if (room) throw new Error('Du bist schon in einem Raum.');
      room = target;
      me = room.addPlayer(socket, nickname);
      socket.join(room.code);
      if (typeof ack === 'function') ack({ ok: true, code: room.code, id: me.id });
      room.broadcast();
    });
  });

  /* --------------------------- Profilbild ------------------------- */

  socket.on('image', ({ dataUrl }) => {
    need(() => {
      if (!room || !me) throw new Error('Nicht im Raum.');
      const value = String(dataUrl || '');
      if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(value)) {
        throw new Error('Bitte ein Bild waehlen (PNG, JPG, WEBP oder GIF).');
      }
      if (value.length > CONFIG.maxImageBytes * 1.4) {
        throw new Error('Das Bild ist zu gross - bitte ein kleineres waehlen.');
      }
      me.image = value;
      room.say(`${me.name} hat ein Bild hochgeladen.`);
      room.broadcast();
    });
  });

  socket.on('imageRemove', () => {
    need(() => {
      if (!room || !me) return;
      me.image = null;
      room.broadcast();
    });
  });

  /* ----------------------------- Runde ---------------------------- */

  socket.on('startRound', (payload) => {
    need(() => {
      if (!room || !me) throw new Error('Nicht im Raum.');
      if (me.id !== room.gmId) throw new Error('Nur der Gamemaster startet Runden.');
      const text = clean(payload?.text, 300);
      if (!text) throw new Error('Die Frage darf nicht leer sein.');
      const target = Number(payload?.target);
      if (!Number.isFinite(target) || String(payload?.target ?? '').trim() === '') {
        throw new Error('Bitte die richtige Zahl eintragen.');
      }
      room.startRound({
        text,
        category: payload?.category,
        target,
        unit: payload?.unit,
        step: Number(payload?.step) || 1,
        answerSeconds: Number(payload?.seconds) || 0,
        smallBlind: Number(payload?.smallBlind) || 0,
      });
    });
  });

  socket.on('act', ({ action, amount }) => {
    need(() => {
      if (!room || !me) throw new Error('Nicht im Raum.');
      room.act(me.id, action, amount);
    });
  });

  socket.on('answer', ({ value }) => {
    need(() => {
      if (!room || !me) throw new Error('Nicht im Raum.');
      room.submitAnswer(me.id, value);
    });
  });

  socket.on('setStartMoney', ({ amount }) => {
    need(() => {
      if (!room || !me || me.id !== room.gmId) throw new Error('Nur der Gamemaster.');
      if (room.roundNo > 0) throw new Error('Das Startgeld laesst sich nur vor der ersten Runde setzen.');
      room.setStartMoney(amount);
    });
  });

  socket.on('setPlayerMoney', ({ id, amount }) => {
    need(() => {
      if (!room || !me || me.id !== room.gmId) throw new Error('Nur der Gamemaster.');
      room.setPlayerMoney(id, amount);
    });
  });

  socket.on('closeBetting', () => {
    need(() => {
      if (!room || !me || me.id !== room.gmId) throw new Error('Nur der Gamemaster.');
      room.closeBetting();
    });
  });

  /** Gamemaster beendet die Schaetzphase vorzeitig - dann beginnt die Bietrunde. */
  socket.on('endQuestions', () => {
    need(() => {
      if (!room || !me || me.id !== room.gmId) throw new Error('Nur der Gamemaster.');
      if (room.phase !== 'answer') throw new Error('Es wird gerade nicht geschaetzt.');
      room.startBetting();
    });
  });

  socket.on('nextRound', () => {
    need(() => {
      if (!room || !me || me.id !== room.gmId) throw new Error('Nur der Gamemaster.');
      if (room.phase !== 'result') throw new Error('Es laeuft noch eine Runde.');
      room.phase = 'lobby';
      room.question = null;
      room.result = null;
      room.settled = false;
      room.broadcast();
    });
  });

  socket.on('disconnect', () => {
    if (room && me) room.removePlayer(me.id);
    if (room) room.broadcast();
    if (room && room.players.size === 0) rooms.delete(room.code);
    room = null;
    me = null;
  });
});

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`Quiz Poker laeuft auf Port ${PORT}`);
  if (!process.env.PORT) console.log(`Lokal im Browser: http://localhost:${PORT}`);
});
