// @ts-nocheck
// Supabase Edge Function "hpl-scala": il mazziere della Scala 40 online fra amici.
// Mescola e distribuisce, controlla turni e combinazioni. Le carte in mano restano
// qui sul server: ognuno riceve solo le sue. I tavoli stanno nella stessa tabella
// dei tavoli virtuali (hpl_vr), riconoscibili da state.game === 'scala40'.
// NB: s4An / s4Order sono la stessa logica di s40An / s40Order in index.html.
import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5.9.6";

const S4 = (() => {
  const R = "A23456789TJQK", MAXS = 6, NEXT_MS = 20000, AWAY_MS = 4000;
  const rn = (r) => R.indexOf(r) + 1;
  const val = (c) => c.r === "X" ? 25 : c.r === "A" ? 11 : "TJQK".includes(c.r) ? 10 : +c.r;
  const runV = (n) => n === 1 ? 1 : n === 14 ? 11 : n >= 11 ? 10 : n;
  const SU = { s: "♠", h: "♥", d: "♦", c: "♣" };
  const name = (c) => c.r === "X" ? "Jolly" : ({ A: "Asso", J: "Fante", Q: "Donna", K: "Re", T: "10" }[c.r] || c.r) + " " + SU[c.s];
  const E = (c) => { const e = new Error(c); e.code = c; throw e; };
  function rnd(n) { const a = new Uint32Array(1), lim = Math.floor(0x100000000 / n) * n; let x; do { crypto.getRandomValues(a); x = a[0]; } while (x >= lim); return x % n; }
  function shuffle(d) { for (let i = d.length - 1; i > 0; i--) { const j = rnd(i + 1); const t = d[i]; d[i] = d[j]; d[j] = t; } return d; }
  /* gli id delle carte sono a caso: dall'id non si capisce la carta */
  function deck() {
    const d = [];
    for (let k = 0; k < 2; k++) { for (const s of "shdc") for (const r of R) d.push({ r, s }); d.push({ r: "X", s: "" }, { r: "X", s: "" }); }
    const ids = shuffle(d.map((_, i) => i + 1));
    d.forEach((c, i) => c.id = ids[i]);
    return shuffle(d);
  }
  function an(cards) {
    if (!cards || cards.length < 3) return null;
    const J = cards.filter((c) => c.r === "X"), N = cards.filter((c) => c.r !== "X");
    if (J.length > 1 || !N.length) return null;
    if (N.every((c) => c.r === N[0].r)) {
      const su = new Set(N.map((c) => c.s));
      if (su.size === N.length && cards.length <= 4) {
        const miss = "shdc".split("").filter((s) => !su.has(s));
        return { type: "set", pts: (N[0].r === "A" ? 11 : val(N[0])) * cards.length, rep: J.length ? miss.map((s) => ({ r: N[0].r, s })) : [], seq: null };
      }
    }
    if (!N.every((c) => c.s === N[0].s)) return null;
    const suit = N[0].s, aces = N.filter((c) => c.r === "A").length;
    if (aces > 1) return null;
    for (const hi of aces ? [false, true] : [false]) {
      const rk = N.map((c) => c.r === "A" ? (hi ? 14 : 1) : rn(c.r)).sort((a, b) => a - b);
      if (new Set(rk).size !== rk.length) continue;
      let lo = rk[0], top = rk[rk.length - 1];
      const gaps = top - lo + 1 - rk.length;
      if (gaps > J.length) continue;
      const extra = J.length - gaps;
      if (extra) { if (top < 14) top++; else if (lo > 1) lo--; else continue; }
      if (top - lo + 1 > 13) continue;
      const seq = [], have = new Set(rk); let pts = 0; const rep = [];
      for (let n = lo; n <= top; n++) { pts += runV(n); if (have.has(n)) seq.push(n); else { seq.push(0); rep.push({ r: R[(n - 1) % 13], s: suit }); } }
      return { type: "run", pts, rep, seq, lo, top, suit };
    }
    return null;
  }
  function order(cards) {
    const a = an(cards); if (!a) return cards;
    if (a.type === "set") return cards.slice().sort((x, y) => x.r === "X" ? 1 : y.r === "X" ? -1 : "shdc".indexOf(x.s) - "shdc".indexOf(y.s));
    const J = cards.find((c) => c.r === "X"), N = cards.filter((c) => c.r !== "X");
    return a.seq.map((n) => { const r = n === 0 ? null : R[(n - 1) % 13]; return r ? N.find((c) => c.r === r) : J; }).filter(Boolean);
  }
  function canAttach(m, add) {
    if (!an(m.cards.concat(add))) return false;
    const ma = an(m.cards);
    if (add.length === 1 && add[0].r !== "X" && ma && ma.rep.some((x) => x.r === add[0].r && x.s === add[0].s)) return false;
    return true;
  }
  function swapOk(m, c) { if (c.r === "X") return false; const a = an(m.cards); return !!(a && a.rep.length && m.cards.some((x) => x.r === "X") && a.rep.some((x) => x.r === c.r && x.s === c.s)); }

  function initState(room) { return { game: "scala40", room: room || null, closed: false, v: 0, cfg: { mode: "101", turnSec: 90, re: false }, seats: Array(MAXS).fill(null), phase: "wait", round: 0, dealer: -1, turn: -1, deadline: 0, pitTop: null, pitN: 0, stockN: 0, melds: [], uid: 0, fromPit: null, mustJ: null, acts: 0, log: [], res: null, nextAt: 0, matchNo: 0, lastAct: null, sc: [] }; }
  const maxSeats = (st) => Math.min(MAXS, Math.max(2, (st.room && st.room.maxSeats) || 4));
  const seatOf = (st, acct) => st.seats.findIndex((s) => s && s.acct === acct);
  const live = (st, i) => !!(st.seats[i] && !st.seats[i].out);
  const nextLive = (st, from) => { const n = st.seats.length; for (let k = 1; k <= n; k++) { const i = ((from + k) % n + n) % n; if (live(st, i)) return i; } return -1; };
  const playing = (st) => st.phase === "draw" || st.phase === "play";
  const say = (st, t, now) => { st.log = (st.log || []).concat([{ t, at: now }]).slice(-8); };
  const bump = (st, i) => { if (st.seats[i]) st.seats[i].hv = (st.seats[i].hv || 0) + 1; };
  const hand = (st, priv, i) => (priv.hands || {})[st.seats[i].acct] || [];
  const setHand = (st, priv, i, h) => { priv.hands = priv.hands || {}; priv.hands[st.seats[i].acct] = h; st.seats[i].n = h.length; bump(st, i); };
  function syncPiles(st, priv) { const p = priv.pit || []; st.pitTop = p.length ? p[p.length - 1] : null; st.pitN = p.length; st.stockN = (priv.stock || []).length; }
  const mark = (st, i, t, now) => { st.lastAct = { i, t, at: now, n: ((st.lastAct && st.lastAct.n) || 0) + 1 }; };
  const turnMs = (st, i) => st.seats[i] && st.seats[i].away ? AWAY_MS : Math.max(30, st.cfg.turnSec || 90) * 1000;

  function sit(st, who, seat) {
    if (st.closed) E("room_closed");
    if (seatOf(st, who.acct) >= 0) return false;
    if (st.phase !== "wait" && st.phase !== "matchEnd") E("started");
    const ms = maxSeats(st);
    let i = seat != null && seat >= 0 && seat < ms && !st.seats[seat] ? seat : -1;
    if (i < 0) for (let k = 0; k < ms; k++) if (!st.seats[k]) { i = k; break; }
    if (i < 0) E("table_full");
    st.seats[i] = { acct: who.acct, pid: who.pid, name: who.name, score: 0, out: st.phase === "matchEnd", opened: false, n: 0, hv: 0, last: 0, away: false, to: 0 };
    return true;
  }
  /* limite di punti: a 101, 151 o 201 si è fuori; "one" è una smazzata sola */
  const LIM = (st) => ({ "101": 101, "151": 151, "201": 201 })[st.cfg.mode] || 0;
  /* una carta "attacca" se si può aggiungere a una combinazione sul tavolo (anche al posto del jolly) */
  function attaches(st, c) { return c.r !== "X" && st.melds.some((m) => canAttach(m, [c]) || swapOk(m, c)); }
  /* regolamento: non si scarta una carta che attacca, salvo che sia l'ultima (si chiude)
     o che tutte le altre carte scartabili attacchino anche loro (altrimenti il giocatore resterebbe bloccato) */
  function discBlocked(st, h, c) {
    if (h.length <= 1 || !attaches(st, c)) return false;
    const others = h.filter((x) => x.id !== c.id && x.r !== "X" && x.id !== st.fromPit);
    return !others.every((x) => attaches(st, x));
  }
  function config(st, c) {
    if (playing(st) || st.phase === "roundEnd") E("started");
    if (["101", "151", "201", "one"].includes(c.mode)) st.cfg.mode = c.mode;
    if (typeof c.re === "boolean") st.cfg.re = c.re;
    if ([45, 60, 90, 120, 180].includes(Number(c.turnSec))) st.cfg.turnSec = Number(c.turnSec);
    if (Number.isInteger(Number(c.maxSeats)) && st.room) { const m = Number(c.maxSeats); if (m >= 2 && m <= MAXS && m >= st.seats.filter(Boolean).length) st.room.maxSeats = m; }
    return true;
  }
  function deal(st, priv, now) {
    const d = deck();
    st.round++;
    const L = st.seats.map((_, i) => i).filter((i) => live(st, i));
    priv.hands = {};
    st.seats.forEach((s, i) => { if (!s) return; s.opened = false; s.last = 0; s.n = 0; if (!s.out) priv.hands[s.acct] = []; bump(st, i); });
    st.dealer = nextLive(st, st.dealer < 0 ? rnd(st.seats.length) : st.dealer);
    for (let k = 0; k < 13; k++) L.forEach((i) => priv.hands[st.seats[i].acct].push(d.pop()));
    L.forEach((i) => st.seats[i].n = 13);
    /* la prima carta scoperta non può essere un jolly: torna in fondo al mazzo */
    let top = d.pop(); while (top.r === "X") { d.unshift(top); top = d.pop(); }
    priv.pit = [top]; priv.stock = d; priv.drawn = {};
    st.melds = []; st.fromPit = null; st.mustJ = null; st.acts = 0; st.res = null; st.log = []; st.nextAt = 0;
    st.turn = nextLive(st, st.dealer); st.phase = "draw"; st.deadline = now + turnMs(st, st.turn);
    syncPiles(st, priv); mark(st, st.dealer, "deal", now);
    say(st, "Smazzata " + st.round + ": distribuisce " + st.seats[st.dealer].name, now);
  }
  function start(st, priv, now) {
    if (st.closed) E("room_closed");
    if (playing(st) || st.phase === "roundEnd") return false;
    const sat = st.seats.filter(Boolean);
    if (sat.length < 2) E("need_players");
    sat.forEach((s) => { s.score = 0; s.out = false; s.last = 0; s.to = 0; s.away = false; s.re = 0; delete s.reIn; delete s.place; });
    st.round = 0; st.matchNo = (st.matchNo || 0) + 1; st.dealer = -1; st.sc = []; st.lastAct = null;
    if (st.room) st.room.started = true;
    deal(st, priv, now);
    return true;
  }
  function stockCard(st, priv, now) {
    if (!priv.stock.length) {
      const top = priv.pit.pop();
      priv.stock = shuffle(priv.pit); priv.pit = top ? [top] : [];
      say(st, "Mazzo finito: si rimescolano gli scarti", now);
    }
    return priv.stock.pop() || null;
  }
  function endRound(st, priv, w, now) {
    st.phase = "roundEnd";
    const rows = [];
    st.seats.forEach((s, i) => {
      if (!s || s.out) return;
      const h = priv.hands[s.acct] || [];
      const pts = i === w ? 0 : s.opened ? h.reduce((a, c) => a + val(c), 0) : 100;
      s.last = pts; s.score += pts; rows.push({ i, pts });
    });
    st.sc = (st.sc || []).concat([{ r: st.round, w, p: Object.fromEntries(rows.map((x) => [x.i, x.pts])) }]);
    const lim = LIM(st);
    if (lim) {
      /* chi arriva al limite è fuori; con il rientro torna in gioco (una volta) con il punteggio
         più alto tra chi è ancora dentro, purché ne restino almeno due */
      const bust = st.seats.map((_, i) => i).filter((i) => { const s = st.seats[i]; return s && !s.out && s.score >= lim; });
      const inn = st.seats.filter((s) => s && !s.out && s.score < lim);
      bust.forEach((i) => {
        const s = st.seats[i];
        if (st.cfg.re && inn.length >= 2 && !s.re) {
          const hi = Math.max(...inn.map((x) => x.score)); s.re = 1; s.reIn = st.round; s.score = hi;
          say(st, s.name + " rientra con " + hi + " punti", now);
        } else { s.out = true; s.outAt = st.round; }
      });
    }
    const alive = st.seats.map((s, i) => i).filter((i) => live(st, i));
    let winner = null;
    if (st.cfg.mode === "one") winner = w;
    else if (alive.length <= 1) winner = alive.length ? alive[0] : w;
    /* a fine smazzata tutti vedono le carte rimaste in mano */
    const shown = {};
    st.seats.forEach((s, i) => { if (s && priv.hands[s.acct] && i !== w) shown[i] = order(priv.hands[s.acct]).slice(0, 14); });
    st.res = { w, rows, winner, shown };
    if (winner != null) {
      st.phase = "matchEnd"; st.room && (st.room.started = false);
      const rk = st.seats.map((s, i) => s ? { i, name: s.name, acct: s.acct, score: s.score, out: !!s.out } : null).filter(Boolean)
        .sort((a, b) => (a.i === winner ? -1 : b.i === winner ? 1 : 0) || a.score - b.score);
      st.res.ranking = rk;
      say(st, st.seats[winner].name + " vince la partita", now);
    } else st.nextAt = now + NEXT_MS;
    st.deadline = 0;
  }
  function endTurn(st, priv, i, now) {
    st.fromPit = null; st.mustJ = null; st.acts = 0;
    const s = st.seats[i];
    if (s && !s.out && !hand(st, priv, i).length) { say(st, s.name + " chiude!", now); return endRound(st, priv, i, now); }
    st.turn = nextLive(st, i); st.phase = "draw"; st.deadline = now + turnMs(st, st.turn);
  }
  /* toglie dalla mano le carte con questi id (tutte presenti, nessun doppione) */
  function take(st, priv, i, ids) {
    const h = hand(st, priv, i), set = new Set(ids);
    if (!Array.isArray(ids) || !ids.length || set.size !== ids.length) E("bad_cards");
    const cs = ids.map((id) => h.find((c) => c.id === id));
    if (cs.some((c) => !c)) E("bad_cards");
    return { cs, rest: h.filter((c) => !set.has(c.id)) };
  }
  function act(st, priv, who, mv, now) {
    if (!playing(st)) E("not_playing");
    const i = seatOf(st, who.acct);
    if (i < 0 || i !== st.turn) E("not_your_turn");
    const s = st.seats[i], t = mv && mv.t;
    s.to = 0; s.away = false;
    if (t === "draw") {
      if (st.phase !== "draw") E("bad_phase");
      let c;
      if (mv.from === "pit") {
        if (!priv.pit.length) E("empty_pit");
        c = priv.pit.pop(); st.fromPit = c.id; mark(st, i, "pit", now);
        say(st, s.name + " prende " + name(c) + " dagli scarti", now);
      } else { c = stockCard(st, priv, now); if (!c) E("no_cards"); st.fromPit = null; mark(st, i, "draw", now); say(st, s.name + " pesca dal mazzo", now); }
      setHand(st, priv, i, hand(st, priv, i).concat([c]));
      priv.drawn = priv.drawn || {}; priv.drawn[s.acct] = c.id;
      st.phase = "play"; st.acts = 0; st.deadline = Math.max(st.deadline, now + 30000);
    } else if (t === "unpit") {
      if (st.phase !== "play" || !st.fromPit || st.acts) E("bad_phase");
      const { cs, rest } = take(st, priv, i, [st.fromPit]);
      priv.pit.push(cs[0]); setHand(st, priv, i, rest); st.fromPit = null; st.phase = "draw"; mark(st, i, "unpit", now);
      say(st, s.name + " rimette lo scarto", now);
    } else if (t === "open") {
      if (st.phase !== "play" || s.opened) E("bad_phase");
      const M = (mv.melds || []).map((m) => (m || []).map(Number));
      if (!M.length) E("bad_cards");
      const all = [].concat(...M);
      const { rest } = take(st, priv, i, all);
      const h = hand(st, priv, i), byId = (id) => h.find((c) => c.id === id);
      let pts = 0;
      const melds = M.map((ids) => { const cs = ids.map(byId), a = an(cs); if (!a) E("bad_meld"); pts += a.pts; return cs; });
      if (pts < 40) E("need_40");
      if (!rest.length) E("keep_one");
      if (st.fromPit && !all.includes(st.fromPit)) E("pit_unused");
      melds.forEach((cs) => st.melds.push({ id: ++st.uid, owner: i, cards: order(cs), at: now }));
      setHand(st, priv, i, rest); s.opened = true; st.fromPit = null; st.acts++;
      if (st.mustJ && all.includes(st.mustJ)) st.mustJ = null;
      mark(st, i, "open", now);
      say(st, s.name + " apre con " + pts + " punti", now);
    } else if (t === "meld") {
      if (st.phase !== "play" || !s.opened) E("bad_phase");
      const ids = (mv.ids || []).map(Number), { cs, rest } = take(st, priv, i, ids);
      if (!an(cs)) E("bad_meld");
      if (!rest.length) E("keep_one");
      st.melds.push({ id: ++st.uid, owner: i, cards: order(cs), at: now });
      setHand(st, priv, i, rest); st.acts++;
      if (st.mustJ && ids.includes(st.mustJ)) st.mustJ = null;
      if (st.fromPit && ids.includes(st.fromPit)) st.fromPit = null;
      mark(st, i, "meld", now);
      say(st, s.name + " cala una combinazione", now);
    } else if (t === "att") {
      if (st.phase !== "play" || !s.opened) E("bad_phase");
      const m = st.melds.find((x) => x.id === Number(mv.mid));
      if (!m) E("no_meld");
      const ids = (mv.ids || []).map(Number), { cs, rest } = take(st, priv, i, ids);
      if (cs.length === 1 && swapOk(m, cs[0])) {
        const J = m.cards.find((x) => x.r === "X");
        m.cards = order(m.cards.filter((x) => x !== J).concat(cs)); m.at = now;
        setHand(st, priv, i, rest.concat([J])); st.mustJ = J.id; st.acts++;
        mark(st, i, "swap", now);
        say(st, s.name + " prende il jolly dal tavolo", now);
      } else {
        if (!canAttach(m, cs)) E("no_attach");
        if (!rest.length) E("keep_one");
        m.cards = order(m.cards.concat(cs)); m.at = now;
        setHand(st, priv, i, rest); st.acts++;
        if (st.mustJ && ids.includes(st.mustJ)) st.mustJ = null;
        if (st.fromPit && ids.includes(st.fromPit)) st.fromPit = null;
        mark(st, i, "att", now);
        say(st, s.name + " attacca " + (cs.length === 1 ? name(cs[0]) : cs.length + " carte"), now);
      }
    } else if (t === "disc") {
      if (st.phase !== "play") E("bad_phase");
      const id = Number(mv.id), { cs, rest } = take(st, priv, i, [id]), c = cs[0];
      if (st.fromPit && !s.opened) E("pit_unused");
      if (id === st.fromPit && rest.some((x) => x.r !== "X")) E("pit_back");
      if (st.mustJ && hand(st, priv, i).some((x) => x.id === st.mustJ)) E("must_joker");
      if (c.r === "X" && rest.some((x) => x.r !== "X")) E("no_joker_disc");
      if (discBlocked(st, hand(st, priv, i), c)) E("attaches");
      priv.pit.push(c); setHand(st, priv, i, rest); mark(st, i, "disc", now);
      say(st, s.name + " scarta " + name(c), now);
      endTurn(st, priv, i, now);
    } else E("bad_action");
    syncPiles(st, priv);
    return true;
  }
  /* tempo scaduto (o giocatore assente): pesca dal mazzo e scarta la carta più alta */
  function autoPlay(st, priv, now) {
    const i = st.turn, s = st.seats[i];
    if (!s) return;
    if (st.phase === "draw") {
      const c = stockCard(st, priv, now); if (c) setHand(st, priv, i, hand(st, priv, i).concat([c]));
      st.phase = "play"; st.fromPit = null;
    } else if (st.fromPit && !s.opened) {
      const h = hand(st, priv, i), pc = h.find((x) => x.id === st.fromPit);
      if (pc) { priv.pit.push(pc); const c = stockCard(st, priv, now); setHand(st, priv, i, h.filter((x) => x !== pc).concat(c ? [c] : [])); }
      st.fromPit = null;
    }
    let h = hand(st, priv, i);
    if (st.mustJ) {
      const J = h.find((x) => x.id === st.mustJ), m = J && h.length > 1 && st.melds.find((mm) => canAttach(mm, [J]));
      if (m) { m.cards = order(m.cards.concat([J])); h = h.filter((x) => x !== J); setHand(st, priv, i, h); }
    }
    const pool = h.filter((c) => c.id !== st.fromPit && c.r !== "X"), free = pool.filter((c) => !discBlocked(st, h, c));
    const c = (free.length ? free : pool.length ? pool : h).slice().sort((a, b) => val(b) - val(a))[0];
    if (c) { priv.pit.push(c); setHand(st, priv, i, h.filter((x) => x !== c)); mark(st, i, "disc", now); say(st, s.name + (s.away ? " è assente: scarta " : " finisce il tempo: scarta ") + name(c), now); }
    endTurn(st, priv, i, now);
    syncPiles(st, priv);
  }
  function tick(st, priv, now) {
    if (st.closed) return false;
    if (playing(st) && st.deadline && now >= st.deadline) {
      const s = st.seats[st.turn];
      if (s && !s.away) { s.to = (s.to || 0) + 1; if (s.to >= 2) s.away = true; }
      autoPlay(st, priv, now);
      return true;
    }
    if (st.phase === "roundEnd" && st.nextAt && now >= st.nextAt) { deal(st, priv, now); return true; }
    return false;
  }
  function next(st, priv, who, now) {
    if (st.phase !== "roundEnd") return false;
    if (seatOf(st, who.acct) < 0) E("not_seated");
    deal(st, priv, now); return true;
  }
  function leave(st, priv, who, now) {
    const i = seatOf(st, who.acct);
    if (i < 0) return false;
    const s = st.seats[i];
    if (st.phase === "wait" || st.phase === "matchEnd") st.seats[i] = null;
    else {
      // a partita in corso: chi si alza è fuori, le sue carte tornano sotto il mazzo
      const h = (priv.hands || {})[s.acct] || [];
      priv.stock = h.concat(priv.stock || []); delete priv.hands[s.acct];
      const wasTurn = playing(st) && st.turn === i;
      if (wasTurn && st.fromPit) { /* lo scarto preso torna in cima */ const k = priv.stock.findIndex((c) => c.id === st.fromPit); if (k >= 0) priv.pit.push(priv.stock.splice(k, 1)[0]); }
      s.out = true; s.left = true; s.n = 0; s.score = Math.max(s.score, LIM(st) || 101);
      say(st, s.name + " si alza dal tavolo", now);
      const alive = st.seats.map((x, k) => k).filter((k) => live(st, k));
      if (alive.length <= 1) {
        st.phase = "matchEnd"; st.room && (st.room.started = false); st.deadline = 0;
        const w = alive[0];
        st.res = { w: w ?? i, rows: [], winner: w ?? null, shown: {}, ranking: st.seats.map((x, k) => x ? { i: k, name: x.name, acct: x.acct, score: x.score, out: !!x.out } : null).filter(Boolean).sort((a, b) => (a.i === w ? -1 : b.i === w ? 1 : 0) || a.score - b.score) };
        if (w != null) say(st, st.seats[w].name + " vince la partita", now);
      } else if (wasTurn) { st.fromPit = null; st.mustJ = null; st.acts = 0; st.turn = nextLive(st, i); st.phase = "draw"; st.deadline = now + turnMs(st, st.turn); }
      else if (st.dealer === i) { /* niente: il mazziere conta solo alla prossima smazzata */ }
      syncPiles(st, priv);
    }
    if (!st.seats.some((x) => x && !x.left)) { st.closed = true; st.closedAt = now; }
    return true;
  }
  return { initState, sit, config, start, act, tick, next, leave, seatOf, maxSeats, an };
})();

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-region",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o) => new Response(JSON.stringify(o), { headers: { ...cors, "Content-Type": "application/json" } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
const SB_URL = Deno.env.get("SUPABASE_URL");
const JWKS = createRemoteJWKSet(new URL(SB_URL + "/auth/v1/.well-known/jwks.json"));
async function authSub(jwt) {
  if (!jwt) return null;
  try {
    const { payload } = await jwtVerify(jwt, JWKS, { issuer: SB_URL + "/auth/v1" });
    return payload.role === "authenticated" && payload.sub ? String(payload.sub) : null;
  } catch (_) {
    const { data } = await db.auth.getUser(jwt).catch(() => ({ data: null }));
    return data?.user?.id || null;
  }
}
const rid = () => "s4" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const mine = (st, priv, acct) => {
  const h = (priv.hands || {})[acct];
  return h ? { cards: h, drawn: (priv.drawn || {})[acct] ?? null } : { cards: null, drawn: null };
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const [sub, body] = await Promise.all([authSub(jwt), req.json()]);
    if (!sub) return json({ error: "not_signed_in" });
    const tid = String(body.table_id ?? "");
    const action = String(body.action ?? "state");
    let room = String(body.room_id ?? "");

    if (action === "create") {
      const { data: C } = await db.rpc("hpl_vr_ctx", { p_uid: sub, p_tid: tid, p_rid: "" });
      if (!C?.member) return json({ error: "not_member" });
      if (!C.acct || !C.pid) return json({ error: "no_player" });
      await db.rpc("hpl_vr_gc", { p_tid: tid });
      const { count: nRooms } = await db.from("hpl_vr").select("room_id", { count: "exact", head: true }).eq("table_id", tid);
      if ((nRooms ?? C.rooms ?? 0) >= 12) return json({ error: "too_many_rooms" });
      const now = Date.now();
      room = rid();
      const ms = Number.isInteger(Number(body.maxSeats)) && Number(body.maxSeats) >= 2 && Number(body.maxSeats) <= 6 ? Number(body.maxSeats) : 4;
      const name = String(body.name || "").trim().slice(0, 28) || "Scala di " + String(C.name).split(" ")[0];
      const st = S4.initState({ id: room, name, maxSeats: ms, createdBy: C.name, createdAt: now, started: false });
      try { S4.config(st, body.cfg || {}); S4.sit(st, { acct: C.acct, pid: C.pid, name: C.name }, 0); }
      catch (e) { return json({ error: e.code || String(e.message || e) }); }
      const { data: ok, error } = await db.rpc("hpl_vr_save", { p_tid: tid, p_rid: room, p_v: -1, p_state: st, p_priv: {} });
      if (error) return json({ error: error.message });
      if (!ok) return json({ error: "busy" });
      return json({ ok: true, state: st, cards: null, now, rid: room });
    }

    for (let attempt = 0; attempt < 6; attempt++) {
      const { data: C, error: ce } = await db.rpc("hpl_vr_ctx", { p_uid: sub, p_tid: tid, p_rid: room });
      if (ce) return json({ error: ce.message });
      if (!C?.member) return json({ error: "not_member" });
      if (!C.acct || !C.pid) return json({ error: "no_player" });
      if (!C.state) return json({ error: "room_gone", gone: true });
      if (C.state.game !== "scala40") return json({ error: "not_scala" });
      const who = { acct: C.acct, pid: C.pid, name: C.name };
      if (action === "kill") {
        if (!C.mgr) return json({ error: "not_manager" });
        await db.rpc("hpl_vr_del", { p_tid: tid, p_rid: room });
        return json({ ok: true, deleted: true, now: Date.now() });
      }
      const st = C.state, v = C.v, priv = C.priv || {};
      const seated = S4.seatOf(st, C.acct) >= 0;
      if (["config", "start", "next"].includes(action) && !seated) return json({ error: "not_seated", state: st, now: Date.now() });
      const now = Date.now();
      let changed = false;
      try {
        if (st.closed && !["state", "leave"].includes(action)) throw Object.assign(new Error("room_closed"), { code: "room_closed" });
        if (action === "sit") changed = S4.sit(st, who, body.seat == null ? null : Number(body.seat));
        else if (action === "leave") changed = S4.leave(st, priv, who, now);
        else if (action === "config") changed = S4.config(st, body.cfg || {});
        else if (action === "start") changed = S4.start(st, priv, now);
        else if (action === "next") changed = S4.next(st, priv, who, now);
        else if (action === "act") changed = S4.act(st, priv, who, body.move || {}, now);
        else if (action === "tick") changed = S4.tick(st, priv, now);
      } catch (e) {
        return json({ error: e.code || String(e.message || e), state: st, ...mine(st, priv, C.acct), now });
      }
      if (st.closed && !st.seats.some((x) => x && !x.left)) {
        await db.rpc("hpl_vr_del", { p_tid: tid, p_rid: room });
        return json({ ok: true, state: st, deleted: true, now });
      }
      if (changed) {
        st.v = v + 1;
        const { data: saved, error: se } = await db.rpc("hpl_vr_save", { p_tid: tid, p_rid: room, p_v: v, p_state: st, p_priv: priv });
        if (se) return json({ error: se.message });
        if (!saved) { await sleep(30 + Math.random() * 90); continue; }
      }
      return json({ ok: true, state: st, ...mine(st, priv, C.acct), now });
    }
    return json({ error: "busy" });
  } catch (e) {
    return json({ error: String(e?.message || e) });
  }
});
