// @ts-nocheck
// Supabase Edge Function "hpl-board": l'arbitro dei giochi da tavolo con gli amici
// (Tris, Mulino, Dama italiana, Scacchi, Domino). Controlla turni e mosse con le
// stesse regole dell'app (il motore BG qui sotto è identico a quello di index.html).
// I tavoli stanno nella tabella dei tavoli virtuali (hpl_vr) con state.game === 'board'.
// Le tessere del domino restano qui (hpl_vr_priv): ognuno riceve solo le sue.
import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5.9.6";

/*BG-ENGINE-START*/
/* Motore dei giochi da tavolo: regole, mosse legali, fine partita e computer.
   È lo stesso codice nell'app (index.html) e nel server (hpl-board): l'app lo usa
   per mostrare le mosse possibili e per giocare contro il computer, il server per
   decidere se una mossa è valida nelle partite con gli amici. */
const BG = (() => {
  const E = (c) => { const e = new Error(c); e.code = c; throw e; };
  function rnd(n) { const a = new Uint32Array(1), lim = Math.floor(0x100000000 / n) * n; let x; do { crypto.getRandomValues(a); x = a[0]; } while (x >= lim); return x % n; }
  const shuffle = (d) => { for (let i = d.length - 1; i > 0; i--) { const j = rnd(i + 1); const t = d[i]; d[i] = d[j]; d[j] = t; } return d; };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  /* minimax con potatura alfa-beta, dal punto di vista del giocatore p */
  function mm(G, B, p, d, a, b) {
    if (B.over) return B.over.w === -1 ? 0 : (B.over.w === p ? 1e6 + d : -1e6 - d);
    const ms = G.legal(B, null, B.turn);
    if (!ms.length) { const w = G.stuck(B); return w === -1 ? 0 : (w === p ? 1e6 + d : -1e6 - d); }
    if (d <= 0) return G.eval(B, p);
    const max = B.turn === p; let best = max ? -Infinity : Infinity;
    for (const m of G.order ? G.order(B, ms) : ms) {
      const C = G.clone(B); G.play(C, null, C.turn, m, true);
      const v = mm(G, C, p, d - 1, a, b);
      if (max) { if (v > best) best = v; if (best > a) a = best; } else { if (v < best) best = v; if (best < b) b = best; }
      if (a >= b) break;
    }
    return best;
  }
  function think(G, B, p, lvl) {
    const ms = G.legal(B, null, p); if (ms.length <= 1) return ms[0];
    if (lvl === 0 && rnd(100) < 30) return ms[rnd(ms.length)];
    const d = G.depth[lvl] || 2; let best = -Infinity, pick = [];
    for (const m of shuffle(ms.slice())) {
      const C = G.clone(B); G.play(C, null, C.turn, m, true);
      const v = mm(G, C, p, d - 1, -Infinity, Infinity) + (lvl === 0 ? rnd(40) : 0);
      if (v > best) { best = v; pick = [m]; } else if (v === best) pick.push(m);
    }
    return pick[rnd(pick.length)];
  }

  /* ------------------------------ TRIS ------------------------------ */
  const TL = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
  const tris = {
    N: [2, 2], depth: [2, 4, 9],
    cfg: () => ({}),
    init() { return { B: { b: Array(9).fill(-1), turn: 0, over: null, last: -1, n: 0 }, P: null }; },
    legal(B, P, i) { if (B.over || i !== B.turn) return []; const r = []; B.b.forEach((v, c) => { if (v < 0) r.push({ c }); }); return r; },
    play(B, P, i, m, sim) {
      if (!sim) { if (B.over) E("over"); if (i !== B.turn) E("not_your_turn"); }
      const c = Number(m.c); if (!(c >= 0 && c < 9) || B.b[c] >= 0) E("bad_move");
      B.b[c] = i; B.last = c; B.n++;
      const L = TL.find((l) => l.every((k) => B.b[k] === i));
      if (L) B.over = { w: i, why: "line", line: L }; else if (B.n === 9) B.over = { w: -1, why: "full" }; else B.turn = 1 - i;
    },
    clone: (B) => ({ ...B, b: B.b.slice() }),
    stuck: () => -1,
    eval: () => 0,
    see: () => null,
  };

  /* ------------------------------ MULINO ------------------------------ */
  /* 24 punti: anello r (0 esterno, 1 medio, 2 interno), posizione k 0..7 in senso orario
     dall'angolo in alto a sinistra. Punto = r*8+k. */
  const MA = [], MILLS = [];
  for (let r = 0; r < 3; r++) for (let k = 0; k < 8; k++) {
    const a = [r * 8 + (k + 1) % 8, r * 8 + (k + 7) % 8];
    if (k % 2) { if (r > 0) a.push((r - 1) * 8 + k); if (r < 2) a.push((r + 1) * 8 + k); }
    MA[r * 8 + k] = a;
  }
  for (let r = 0; r < 3; r++) for (const k of [0, 2, 4, 6]) MILLS.push([r * 8 + k, r * 8 + k + 1, r * 8 + (k + 2) % 8]);
  for (const k of [1, 3, 5, 7]) MILLS.push([k, 8 + k, 16 + k]);
  const inMill = (b, pt) => { const p = b[pt]; return p >= 0 && MILLS.some((M) => M.includes(pt) && M.every((q) => b[q] === p)); };
  const mulino = {
    N: [2, 2], depth: [1, 3, 4], MA, MILLS, inMill,
    cfg: (c) => ({ fly: !c || c.fly !== false }),
    init(cfg) { return { B: { b: Array(24).fill(-1), turn: 0, hand: [9, 9], on: [0, 0], rm: 0, over: null, q: 0, last: null, fly: cfg.fly !== false }, P: null }; },
    legal(B, P, i) {
      if (B.over || i !== B.turn) return [];
      const b = B.b, r = [];
      if (B.rm) {
        const cand = []; b.forEach((v, k) => { if (v === 1 - i) cand.push(k); });
        const free = cand.filter((k) => !inMill(b, k));
        for (const at of (free.length ? free : cand)) r.push({ t: "x", at });
        return r;
      }
      const empty = []; b.forEach((v, k) => { if (v < 0) empty.push(k); });
      if (B.hand[i] > 0) { for (const to of empty) r.push({ t: "p", to }); return r; }
      const fly = B.fly && B.on[i] === 3;
      b.forEach((v, f) => { if (v !== i) return; for (const to of fly ? empty : MA[f].filter((k) => b[k] < 0)) r.push({ t: "m", from: f, to }); });
      return r;
    },
    play(B, P, i, m, sim) {
      if (!sim) { if (B.over) E("over"); if (i !== B.turn) E("not_your_turn"); if (!mulino.legal(B, P, i).some((x) => same(x, { t: m.t, ...(m.t === "x" ? { at: Number(m.at) } : m.t === "p" ? { to: Number(m.to) } : { from: Number(m.from), to: Number(m.to) }) }))) E(B.rm ? "bad_remove" : "bad_move"); }
      const b = B.b, o = 1 - i;
      if (m.t === "x") { const at = Number(m.at); b[at] = -1; B.on[o]--; B.rm = 0; B.q = 0; B.last = { t: "x", at, by: i, prev: B.last }; return mulino.end(B, i); }
      let to = Number(m.to);
      if (m.t === "p") { b[to] = i; B.hand[i]--; B.on[i]++; B.last = { t: "p", to, by: i }; }
      else { b[Number(m.from)] = -1; b[to] = i; B.last = { t: "m", from: Number(m.from), to, by: i }; }
      if (inMill(b, to) && b.some((v) => v === o)) { B.rm = 1; B.last.mill = 1; return; }
      if (!B.hand[0] && !B.hand[1]) B.q++;
      mulino.end(B, i);
    },
    end(B, i) {
      const o = 1 - i; B.turn = o;
      if (B.hand[o] === 0 && B.on[o] < 3) B.over = { w: i, why: "few" };
      else if (!mulino.legal(B, null, o).length) B.over = { w: i, why: "blocked" };
      else if (B.q >= 100) B.over = { w: -1, why: "quiet" };
    },
    clone: (B) => ({ ...B, b: B.b.slice(), hand: B.hand.slice(), on: B.on.slice() }),
    stuck: (B) => 1 - B.turn,
    eval(B, p) {
      const o = 1 - p, b = B.b; let s = (B.on[p] + B.hand[p] - B.on[o] - B.hand[o]) * 100;
      for (const M of MILLS) { let a = 0, c = 0, e = 0; for (const q of M) { if (b[q] === p) a++; else if (b[q] === o) c++; else e++; } if (a === 2 && e === 1) s += 12; if (c === 2 && e === 1) s -= 12; if (a === 3) s += 8; if (c === 3) s -= 8; }
      if (!B.hand[p] && !B.hand[o]) { let mp = 0, mo = 0; b.forEach((v, k) => { if (v === p) mp += MA[k].filter((x) => b[x] < 0).length; else if (v === o) mo += MA[k].filter((x) => b[x] < 0).length; }); s += (mp - mo) * 3; }
      if (B.rm) s += B.turn === p ? 90 : -90;
      return s;
    },
    see: () => null,
  };

  /* ------------------------------ DAMA ITALIANA ------------------------------ */
  /* Casella = r*8+c, r=0 in alto. Si gioca sulle caselle scure ((r+c) pari): così ogni
     giocatore ha la casella scura d'angolo alla sua destra. Bianco (0) in basso e muove
     per primo. Pezzi: 1 pedina bianca, 2 dama bianca, -1 pedina nera, -2 dama nera. */
  const own = (v, p) => (p === 0 ? v > 0 : v < 0);
  const dama = {
    N: [2, 2], depth: [2, 4, 6],
    cfg: () => ({}),
    init() {
      const b = Array(64).fill(0);
      for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) if ((r + c) % 2 === 0) { if (r < 3) b[r * 8 + c] = -1; else if (r > 4) b[r * 8 + c] = 1; }
      return { B: { b, turn: 0, over: null, q: 0, last: null }, P: null };
    },
    caps(B, i) {
      const b = B.b, out = [];
      for (let s = 0; s < 64; s++) {
        const v = b[s]; if (!own(v, i)) continue;
        const king = Math.abs(v) === 2, dirs = king ? [[-1, -1], [-1, 1], [1, -1], [1, 1]] : (i === 0 ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]]);
        const walk = (at, path, caps, kings, firstK) => {
          let more = false;
          const r = at >> 3, c = at & 7;
          if (!king && caps.length && (i === 0 ? r === 0 : r === 7)) { out.push({ p: path, caps, kings, firstK, king }); return; }
          for (const [dr, dc] of dirs) {
            const r1 = r + dr, c1 = c + dc, r2 = r + 2 * dr, c2 = c + 2 * dc;
            if (r2 < 0 || r2 > 7 || c2 < 0 || c2 > 7) continue;
            const m = r1 * 8 + c1, to = r2 * 8 + c2, tv = b[m];
            if (!tv || own(tv, i) || caps.includes(m)) continue;
            if (!king && Math.abs(tv) === 2) continue; /* la pedina non mangia la dama */
            if (b[to] !== 0 && to !== s) continue;
            more = true;
            const k2 = Math.abs(tv) === 2;
            walk(to, path.concat([to]), caps.concat([m]), kings + (k2 ? 1 : 0), firstK < 0 && k2 ? caps.length : firstK);
          }
          if (!more && caps.length) out.push({ p: path, caps, kings, firstK, king });
        };
        walk(s, [s], [], 0, -1);
      }
      if (!out.length) return out;
      /* precedenze del regolamento: più pezzi, poi con la dama, poi più dame, poi la dama incontrata prima */
      let L = out; const best = (f, hi) => { const v = hi ? Math.max(...L.map(f)) : Math.min(...L.map(f)); L = L.filter((x) => f(x) === v); };
      best((x) => x.caps.length, 1); best((x) => (x.king ? 1 : 0), 1); best((x) => x.kings, 1); best((x) => (x.firstK < 0 ? 99 : x.firstK), 0);
      return L;
    },
    legal(B, P, i) {
      if (B.over || i !== B.turn) return [];
      const C = dama.caps(B, i); if (C.length) return C.map((x) => ({ p: x.p }));
      const b = B.b, r = [];
      for (let s = 0; s < 64; s++) {
        const v = b[s]; if (!own(v, i)) continue;
        const dirs = Math.abs(v) === 2 ? [[-1, -1], [-1, 1], [1, -1], [1, 1]] : (i === 0 ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]]);
        for (const [dr, dc] of dirs) { const r1 = (s >> 3) + dr, c1 = (s & 7) + dc; if (r1 < 0 || r1 > 7 || c1 < 0 || c1 > 7) continue; if (!b[r1 * 8 + c1]) r.push({ p: [s, r1 * 8 + c1] }); }
      }
      return r;
    },
    play(B, P, i, m, sim) {
      const path = (m.p || []).map(Number);
      let caps = [];
      if (!sim) {
        if (B.over) E("over"); if (i !== B.turn) E("not_your_turn");
        const C = dama.caps(B, i);
        if (C.length) { const f = C.find((x) => same(x.p, path)); if (!f) E(C.some((x) => x.p[0] === path[0] && x.p.length > 1) || path.length > 2 ? "must_max" : "must_capture"); caps = f.caps; }
        else if (!dama.legal(B, P, i).some((x) => same(x.p, path))) E("bad_move");
      } else if (path.length > 2 || Math.abs((path[1] >> 3) - (path[0] >> 3)) === 2) {
        for (let k = 1; k < path.length; k++) caps.push(((path[k - 1] >> 3) + (path[k] >> 3)) / 2 * 8 + ((path[k - 1] & 7) + (path[k] & 7)) / 2);
      }
      const b = B.b, from = path[0], to = path[path.length - 1]; let v = b[from];
      const man = Math.abs(v) === 1, cv = caps.map((c) => b[c]);
      b[from] = 0; for (const c of caps) b[c] = 0;
      let crown = false; if (man && (i === 0 ? to >> 3 === 0 : to >> 3 === 7)) { v = i === 0 ? 2 : -2; crown = true; }
      b[to] = v;
      B.last = { p: path, caps, cv, by: i, crown };
      B.q = caps.length || man ? 0 : B.q + 1;
      const o = 1 - i; B.turn = o;
      if (!b.some((x) => own(x, o))) B.over = { w: i, why: "none" };
      else if (!sim && !dama.legal(B, P, o).length) B.over = { w: i, why: "blocked" };
      else if (B.q >= 80) B.over = { w: -1, why: "quiet" };
    },
    clone: (B) => ({ ...B, b: B.b.slice() }),
    stuck: (B) => 1 - B.turn,
    eval(B, p) {
      let s = 0;
      for (let k = 0; k < 64; k++) { const v = B.b[k]; if (!v) continue; const r = k >> 3, c = k & 7;
        let x = Math.abs(v) === 2 ? 155 : 100 + (v > 0 ? (7 - r) : r) * 3 + (c > 1 && c < 6 ? 4 : 0);
        if (Math.abs(v) === 1 && (v > 0 ? r === 7 : r === 0)) x += 6; /* difesa della riga di fondo */
        s += own(v, p) ? x : -x; }
      return s;
    },
    see: () => null,
  };

  /* ------------------------------ SCACCHI ------------------------------ */
  /* Casella = r*8+c, r=0 è l'ottava traversa. Bianco (0) in basso. Pezzi: PNBRQK bianchi, pnbrqk neri. */
  const N8 = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]], K8 = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
  const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]], ORTH = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  const isW = (x) => x && x === x.toUpperCase(), side = (x) => (!x ? -1 : isW(x) ? 0 : 1);
  const VAL = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 0 };
  function attacked(b, sq, by) {
    const r = sq >> 3, c = sq & 7, up = (x) => (by === 0 ? x.toUpperCase() : x.toLowerCase());
    const pr = by === 0 ? r + 1 : r - 1; /* i pedoni attaccano in avanti */
    for (const dc of [-1, 1]) { const cc = c + dc; if (pr >= 0 && pr < 8 && cc >= 0 && cc < 8 && b[pr * 8 + cc] === up("p")) return true; }
    for (const [dr, dc] of N8) { const rr = r + dr, cc = c + dc; if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && b[rr * 8 + cc] === up("n")) return true; }
    for (const [dr, dc] of K8) { const rr = r + dr, cc = c + dc; if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && b[rr * 8 + cc] === up("k")) return true; }
    for (const [D, set] of [[DIAG, "bq"], [ORTH, "rq"]]) for (const [dr, dc] of D) {
      let rr = r + dr, cc = c + dc;
      while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) { const x = b[rr * 8 + cc]; if (x) { if (side(x) === by && set.includes(x.toLowerCase())) return true; break; } rr += dr; cc += dc; }
    }
    return false;
  }
  const kingSq = (b, p) => b.indexOf(p === 0 ? "K" : "k");
  function pseudo(B, i) {
    const b = B.b, r = [], add = (f, t, pr) => r.push(pr ? { f, t, pr } : { f, t });
    for (let s = 0; s < 64; s++) {
      const x = b[s]; if (side(x) !== i) continue;
      const k = x.toLowerCase(), R = s >> 3, C = s & 7;
      if (k === "p") {
        const d = i === 0 ? -1 : 1, start = i === 0 ? 6 : 1, last = i === 0 ? 0 : 7, r1 = R + d;
        const push = (t) => { if ((t >> 3) === last) for (const pr of "qrbn") add(s, t, pr); else add(s, t); };
        if (r1 >= 0 && r1 < 8 && !b[r1 * 8 + C]) { push(r1 * 8 + C); if (R === start && !b[(R + 2 * d) * 8 + C]) add(s, (R + 2 * d) * 8 + C); }
        for (const dc of [-1, 1]) { const cc = C + dc; if (cc < 0 || cc > 7 || r1 < 0 || r1 > 7) continue; const t = r1 * 8 + cc; if ((b[t] && side(b[t]) !== i) || t === B.ep) push(t); }
      } else if (k === "n" || k === "k") {
        for (const [dr, dc] of k === "n" ? N8 : K8) { const rr = R + dr, cc = C + dc; if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue; const t = rr * 8 + cc; if (side(b[t]) !== i) add(s, t); }
        if (k === "k") {
          const home = i === 0 ? 60 : 4, o = 1 - i, cr = B.cr;
          if (s === home && !attacked(b, s, o)) {
            if (cr.includes(i === 0 ? "K" : "k") && !b[s + 1] && !b[s + 2] && b[s + 3] === (i === 0 ? "R" : "r") && !attacked(b, s + 1, o) && !attacked(b, s + 2, o)) add(s, s + 2);
            if (cr.includes(i === 0 ? "Q" : "q") && !b[s - 1] && !b[s - 2] && !b[s - 3] && b[s - 4] === (i === 0 ? "R" : "r") && !attacked(b, s - 1, o) && !attacked(b, s - 2, o)) add(s, s - 2);
          }
        }
      } else {
        const D = k === "b" ? DIAG : k === "r" ? ORTH : DIAG.concat(ORTH);
        for (const [dr, dc] of D) { let rr = R + dr, cc = C + dc; while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) { const t = rr * 8 + cc; if (b[t]) { if (side(b[t]) !== i) add(s, t); break; } add(s, t); rr += dr; cc += dc; } }
      }
    }
    return r;
  }
  function move(B, m) { /* applica senza controlli; restituisce il pezzo catturato */
    const b = B.b, x = b[m.f], i = side(x), k = x.toLowerCase();
    let cap = b[m.t];
    if (k === "p" && m.t === B.ep && !cap) { const cs = m.t + (i === 0 ? 8 : -8); cap = b[cs]; b[cs] = ""; B.epCap = cs; } else B.epCap = -1;
    b[m.t] = m.pr ? (i === 0 ? m.pr.toUpperCase() : m.pr) : x; b[m.f] = "";
    if (k === "k" && Math.abs(m.t - m.f) === 2) { if (m.t > m.f) { b[m.f + 1] = b[m.f + 3]; b[m.f + 3] = ""; } else { b[m.f - 1] = b[m.f - 4]; b[m.f - 4] = ""; } }
    B.ep = k === "p" && Math.abs(m.t - m.f) === 16 ? (m.f + m.t) / 2 : -1;
    let cr = B.cr;
    const strip = (sq) => { if (sq === 60) cr = cr.replace(/[KQ]/g, ""); if (sq === 4) cr = cr.replace(/[kq]/g, ""); if (sq === 63) cr = cr.replace("K", ""); if (sq === 56) cr = cr.replace("Q", ""); if (sq === 7) cr = cr.replace("k", ""); if (sq === 0) cr = cr.replace("q", ""); };
    strip(m.f); strip(m.t); B.cr = cr;
    B.half = k === "p" || cap ? 0 : B.half + 1;
    return cap;
  }
  const chess = {
    N: [2, 2], depth: [1, 2, 3],
    cfg: () => ({}),
    fen(f) {
      const [pos, t, cr, ep, h, fu] = f.split(" "), b = [];
      for (const ch of pos.replace(/\//g, "")) { if (/\d/.test(ch)) for (let k = 0; k < +ch; k++) b.push(""); else b.push(ch); }
      const sq = ep && ep !== "-" ? (8 - +ep[1]) * 8 + (ep.charCodeAt(0) - 97) : -1;
      return { b, turn: t === "b" ? 1 : 0, cr: cr === "-" ? "" : cr, ep: sq, half: +h || 0, full: +fu || 1, over: null, last: null, hist: {}, chk: false, capt: [[], []] };
    },
    init() { const B = chess.fen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"); B.hist[chess.key(B)] = 1; return { B, P: null }; },
    key: (B) => B.b.map((x) => x || ".").join("") + B.turn + B.cr + B.ep,
    legal(B, P, i) {
      if (B.over || i !== B.turn) return [];
      return pseudo(B, i).filter((m) => { const C = { ...B, b: B.b.slice() }; move(C, m); return !attacked(C.b, kingSq(C.b, i), 1 - i); });
    },
    play(B, P, i, m, sim) {
      const mv = { f: Number(m.f), t: Number(m.t) }; if (m.pr) mv.pr = String(m.pr).toLowerCase();
      if (!sim) {
        if (B.over) E("over"); if (i !== B.turn) E("not_your_turn");
        const L = chess.legal(B, P, i);
        if (!L.some((x) => x.f === mv.f && x.t === mv.t && (x.pr || "") === (mv.pr || ""))) E(L.some((x) => x.f === mv.f && x.t === mv.t) ? "need_promo" : pseudo(B, i).some((x) => x.f === mv.f && x.t === mv.t) ? "in_check" : "bad_move");
      }
      const pc = B.b[mv.f], cap = move(B, mv);
      if (!sim) { if (cap) B.capt = [B.capt[0].concat(i === 0 ? [cap] : []), B.capt[1].concat(i === 1 ? [cap] : [])]; }
      B.last = { f: mv.f, t: mv.t, pc, cap: cap || "", pr: mv.pr || "", ep: B.epCap, by: i };
      const o = 1 - i; B.turn = o; if (i === 1) B.full++;
      B.chk = attacked(B.b, kingSq(B.b, o), i);
      if (sim) return;
      if (!B.half) B.hist = {};
      const k = chess.key(B); B.hist[k] = (B.hist[k] || 0) + 1;
      if (!chess.legal(B, P, o).length) B.over = B.chk ? { w: i, why: "mate" } : { w: -1, why: "stalemate" };
      else if (B.hist[k] >= 3) B.over = { w: -1, why: "repetition" };
      else if (B.half >= 100) B.over = { w: -1, why: "fifty" };
      else if (chess.dead(B.b)) B.over = { w: -1, why: "material" };
    },
    dead(b) {
      const pcs = []; b.forEach((x, s) => { if (x && x.toLowerCase() !== "k") pcs.push([x.toLowerCase(), s]); });
      if (!pcs.length) return true;
      if (pcs.length === 1 && "nb".includes(pcs[0][0])) return true;
      if (pcs.every((x) => x[0] === "b")) { const col = new Set(pcs.map(([, s]) => ((s >> 3) + (s & 7)) % 2)); return col.size === 1; }
      return false;
    },
    clone: (B) => ({ ...B, b: B.b.slice() }),
    stuck: (B) => (attacked(B.b, kingSq(B.b, B.turn), 1 - B.turn) ? 1 - B.turn : -1),
    order: (B, ms) => ms.map((m) => [m, (B.b[m.t] ? VAL[B.b[m.t].toUpperCase()] * 10 - VAL[B.b[m.f].toUpperCase()] : 0) + (m.pr === "q" ? 800 : 0)]).sort((a, b) => b[1] - a[1]).map((x) => x[0]),
    eval(B, p) {
      let s = 0;
      for (let k = 0; k < 64; k++) { const x = B.b[k]; if (!x) continue; const u = x.toUpperCase(), w = isW(x), r = k >> 3, c = k & 7;
        let v = VAL[u];
        const cen = 3.5 - Math.max(Math.abs(r - 3.5), Math.abs(c - 3.5));
        if (u === "N" || u === "B") v += cen * 8; else if (u === "P") v += (w ? 6 - r : r - 1) * 6 + (c > 1 && c < 6 ? cen * 4 : 0); else if (u === "Q") v += cen * 2;
        else if (u === "K") v += (w ? (r === 7 ? 10 : -10) : (r === 0 ? 10 : -10));
        s += (w ? 1 : -1) * v; }
      if (B.chk) s += B.turn === 0 ? -20 : 20;
      return p === 0 ? s : -s;
    },
    see: () => null,
    attacked, side,
  };

  /* ------------------------------ DOMINO ------------------------------ */
  /* Doppio sei, 28 tessere (id = a*7+b con a<=b). A due si pescano 7 tessere, in 3 o 4 se ne pescano 5.
     Chi non può giocare pesca dal mucchio finché non può; finito il mucchio passa. */
  const TILE = []; for (let a = 0; a <= 6; a++) for (let b = a; b <= 6; b++) TILE[a * 7 + b] = [a, b];
  const pips = (h) => h.reduce((s, id) => s + TILE[id][0] + TILE[id][1], 0);
  const domino = {
    N: [2, 4], TILE,
    cfg: (c) => ({ target: [0, 50, 100, 150].includes(Number(c && c.target)) ? Number(c.target) : 100 }),
    init(cfg, n) {
      const B = { n, turn: 0, line: [], L: -1, R: -1, cnt: [], boneN: 0, sc: Array(n).fill(0), target: cfg.target ?? 100, round: 0, lead: -1, need: -1, phase: "play", pass: 0, rEnd: null, over: null, last: null };
      const P = { h: [], bone: [] };
      domino.deal(B, P);
      return { B, P };
    },
    deal(B, P) {
      const ids = shuffle(Object.keys(TILE).map(Number)), per = B.n === 2 ? 7 : 5;
      P.h = []; for (let i = 0; i < B.n; i++) P.h.push(ids.splice(0, per));
      P.bone = ids; B.boneN = ids.length; B.cnt = P.h.map((h) => h.length);
      B.line = []; B.L = B.R = -1; B.pass = 0; B.rEnd = null; B.phase = "play"; B.round++; B.last = null;
      if (B.lead < 0) { /* prima mano: comincia chi ha il doppio più alto (o, senza doppi, la tessera più alta) e lo deve giocare */
        let best = -1, who = 0;
        P.h.forEach((h, i) => h.forEach((id) => { const [a, b] = TILE[id], v = a === b ? 100 + a : a + b + (b / 10); if (v > best) { best = v; who = i; B.need = id; } }));
        B.lead = who;
      } else B.need = -1;
      B.turn = B.lead;
    },
    fits(B, id) { const [a, b] = TILE[id]; if (!B.line.length) return B.need < 0 || B.need === id ? ["r"] : []; const r = []; if (a === B.L || b === B.L) r.push("l"); if ((a === B.R || b === B.R) && !(B.L === B.R && r.length)) r.push("r"); return r; },
    legal(B, P, i) {
      if (B.over || B.phase !== "play" || i !== B.turn || !P) return [];
      const r = []; for (const id of P.h[i]) for (const e of domino.fits(B, id)) r.push({ t: "p", id, e });
      if (r.length) return r;
      return [B.boneN ? { t: "d" } : { t: "pass" }];
    },
    play(B, P, i, m, sim) {
      if (B.over) E("over"); if (B.phase !== "play") E("bad_phase"); if (i !== B.turn) E("not_your_turn");
      const L = domino.legal(B, P, i);
      if (m.t === "p") {
        const id = Number(m.id), e = m.e === "l" ? "l" : "r";
        if (!P.h[i].includes(id)) E("bad_tile");
        if (!L.some((x) => x.t === "p" && x.id === id && x.e === e)) E(B.need >= 0 && !B.line.length ? "need_double" : "no_fit");
        P.h[i] = P.h[i].filter((x) => x !== id); B.cnt[i] = P.h[i].length;
        const [a, b] = TILE[id];
        if (!B.line.length) { B.line = [{ id, a, b }]; B.L = a; B.R = b; }
        else if (e === "l") { const t = b === B.L ? { id, a, b } : { id, a: b, b: a }; B.line.unshift(t); B.L = t.a; }
        else { const t = a === B.R ? { id, a, b } : { id, a: b, b: a }; B.line.push(t); B.R = t.b; }
        B.pass = 0; B.need = -1; B.last = { t: "p", id, e, by: i };
        if (!P.h[i].length) return domino.endRound(B, P, i, "domino");
        B.turn = (i + 1) % B.n; return;
      }
      if (m.t === "d") { if (L[0].t !== "d") E(L[0].t === "p" ? "can_play" : "no_bone"); const id = P.bone.pop(); P.h[i].push(id); B.cnt[i]++; B.boneN = P.bone.length; B.last = { t: "d", by: i }; return; }
      if (m.t === "pass") {
        if (L[0].t !== "pass") E(L[0].t === "p" ? "can_play" : "must_draw");
        B.pass++; B.last = { t: "pass", by: i };
        if (B.pass >= B.n) return domino.endRound(B, P, -1, "block");
        B.turn = (i + 1) % B.n; return;
      }
      E("bad_move");
    },
    endRound(B, P, w, why) {
      const pp = P.h.map(pips);
      if (why === "block") { const mn = Math.min(...pp); const ws = pp.map((v, i) => (v === mn ? i : -1)).filter((x) => x >= 0); w = ws.length === 1 ? ws[0] : -1; }
      const pts = w < 0 ? 0 : pp.reduce((s, v, i) => (i === w ? s : s + v), 0);
      if (w >= 0) B.sc[w] += pts;
      B.rEnd = { w, why, pts, pips: pp, hands: P.h.map((h) => h.slice()) };
      B.phase = "roundEnd"; if (w >= 0) B.lead = w; else B.lead = (B.lead + 1) % B.n;
      if (!B.target || (w >= 0 && B.sc[w] >= B.target)) { B.over = { w, why: B.target ? "target" : "hand" }; }
    },
    next(B, P) { if (B.phase !== "roundEnd" || B.over) return false; domino.deal(B, P); return true; },
    see: (B, P, i) => (P && P.h[i] ? { hand: P.h[i].slice() } : null),
    pips,
    ai(B, P, i) {
      const L = domino.legal(B, P, i); if (L[0].t !== "p") return L[0];
      const h = P.h[i], cnt = {}; h.forEach((id) => { const [a, b] = TILE[id]; cnt[a] = (cnt[a] || 0) + 1; cnt[b] = (cnt[b] || 0) + 1; });
      const sc = (m) => { const [a, b] = TILE[m.id]; let s = a + b + (a === b ? 6 : 0); const nx = m.e === "l" ? (b === B.L ? a : b) : (a === B.R ? b : a); s += (cnt[nx] || 0) * 2; return s + rnd(3); };
      return L.slice().sort((x, y) => sc(y) - sc(x))[0];
    },
  };

  const GAMES = { tris, mulino, dama, scacchi: chess, domino };
  function ai(g, B, P, i, lvl) { const G = GAMES[g]; if (G.ai) return G.ai(B, P, i, lvl); return think(G, B, i, lvl); }

  /* ------------------------------ IL TAVOLO ------------------------------ */
  /* Lo stato pubblico st è uguale per tutti; P (privato) resta sul server: serve solo al domino. */
  const NAMES = { tris: "Tris", mulino: "Mulino", dama: "Dama", scacchi: "Scacchi", domino: "Domino" };
  const T = {
    init(room, g, cfg, seats) {
      const G = GAMES[g]; if (!G) E("bad_game");
      const ms = Math.max(G.N[0], Math.min(G.N[1], Number(seats) || G.N[0]));
      return { game: "board", g, v: 0, closed: false, room: { ...room, maxSeats: ms }, cfg: G.cfg(cfg || {}), lvl: 1, seats: Array(ms).fill(null), phase: "wait", B: null, order: [], res: null, wins: {}, matchNo: 0, offer: -1, lastAct: null };
    },
    seatOf: (st, acct) => st.seats.findIndex((x) => x && x.acct === acct),
    sit(st, who, seat) {
      if (st.closed) E("room_closed");
      if (T.seatOf(st, who.acct) >= 0) return false;
      if (st.phase === "play") E("started");
      let i = seat == null ? st.seats.findIndex((x) => !x) : Number(seat);
      if (i < 0 || i >= st.seats.length) E("table_full"); if (st.seats[i]) E("seat_taken");
      st.seats[i] = { acct: who.acct, pid: who.pid, name: who.name, bot: !!who.bot }; return true;
    },
    config(st, c) { if (st.phase === "play") E("started"); st.cfg = GAMES[st.g].cfg({ ...st.cfg, ...c }); return true; },
    start(st, P) {
      if (st.phase === "play") return false;
      const sat = st.seats.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
      if (sat.length < GAMES[st.g].N[0]) E("need_players");
      /* alla rivincita comincia l'altro */
      const prev = st.order && st.order.length === sat.length && st.order.every((i) => sat.includes(i)) ? st.order : null;
      st.order = prev ? prev.slice(1).concat(prev[0]) : sat;
      const { B, P: pv } = GAMES[st.g].init(st.cfg, st.order.length);
      st.B = B; P.G = pv; st.phase = "play"; st.res = null; st.offer = -1; st.matchNo++; st.lastAct = null;
      return true;
    },
    pOf: (st, acct) => { const s = T.seatOf(st, acct); return s < 0 ? -1 : st.order.indexOf(s); },
    act(st, P, who, mv, now) {
      if (st.phase !== "play") E("bad_phase");
      const s = T.seatOf(st, who.acct), p = st.order.indexOf(s); if (p < 0) E("not_seated");
      const G = GAMES[st.g], B = st.B;
      if (mv.t === "resign") { if (B.over) E("over"); B.over = { w: st.order.length === 2 ? 1 - p : T.leader(st, p), why: "resign", by: p }; }
      else if (mv.t === "draw") {
        if (st.g === "domino" || B.over) E("bad_move");
        if (st.offer >= 0 && st.offer !== p) B.over = { w: -1, why: "agreed" };
        else { st.offer = p; T.mark(st, p, "offer", now); return true; }
      } else if (mv.t === "nodraw") { if (st.offer < 0 || st.offer === p) E("bad_move"); st.offer = -1; T.mark(st, p, "nodraw", now); return true; }
      else if (mv.t === "next") { if (!G.next || !G.next(B, P.G)) return false; T.mark(st, p, "next", now); return true; }
      else { G.play(B, P.G, p, mv, false); if (st.offer >= 0) st.offer = -1; }
      T.mark(st, p, mv.t || "move", now);
      if (B.over) T.finish(st);
      return true;
    },
    leader(st, not) { /* chi vince se uno abbandona a più di due: il punteggio più alto tra gli altri */
      const B = st.B; let w = -1, hi = -1; st.order.forEach((s, p) => { if (p === not) return; const v = B.sc ? B.sc[p] : 0; if (v > hi) { hi = v; w = p; } }); return w; },
    finish(st) {
      const o = st.B.over; st.phase = "over"; st.offer = -1;
      const ws = o.w >= 0 ? st.order[o.w] : -1;
      st.res = { w: ws, why: o.why };
      if (ws >= 0) { const a = st.seats[ws] && st.seats[ws].acct; if (a) st.wins[a] = (st.wins[a] || 0) + 1; }
    },
    leave(st, P, who, now) {
      const s = T.seatOf(st, who.acct); if (s < 0) return false;
      if (st.phase === "play" && st.order.includes(s)) {
        const p = st.order.indexOf(s);
        st.B.over = { w: st.order.length === 2 ? 1 - p : T.leader(st, p), why: "left", by: p };
        T.finish(st);
      }
      st.seats[s] = null; T.mark(st, -1, "leave", now);
      if (!st.seats.some((x) => x && !x.bot)) st.closed = true;
      return true;
    },
    mark(st, p, t, now) { st.lastAct = { p, t, at: now || 0, n: ((st.lastAct && st.lastAct.n) || 0) + 1 }; },
    mine(st, P, acct) { const p = T.pOf(st, acct); return p >= 0 && st.B && GAMES[st.g].see ? GAMES[st.g].see(st.B, P.G, p) : null; },
  };
  return { GAMES, T, ai, NAMES, E };
})();
/*BG-ENGINE-END*/

const { T } = BG;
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
const rid = () => "bg" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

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
      const g = String(body.g || "");
      if (!BG.GAMES[g]) return json({ error: "bad_game" });
      const { data: C } = await db.rpc("hpl_vr_ctx", { p_uid: sub, p_tid: tid, p_rid: "" });
      if (!C?.member) return json({ error: "not_member" });
      if (!C.acct || !C.pid) return json({ error: "no_player" });
      await db.rpc("hpl_vr_gc", { p_tid: tid });
      const { count: nRooms } = await db.from("hpl_vr").select("room_id", { count: "exact", head: true }).eq("table_id", tid);
      if ((nRooms ?? C.rooms ?? 0) >= 12) return json({ error: "too_many_rooms" });
      const now = Date.now();
      room = rid();
      const name = String(body.name || "").trim().slice(0, 28) || BG.NAMES[g] + " di " + String(C.name).split(" ")[0];
      let st;
      try {
        st = T.init({ id: room, name, createdBy: C.name, createdAt: now }, g, body.cfg || {}, Number(body.maxSeats) || 2);
        T.sit(st, { acct: C.acct, pid: C.pid, name: C.name }, 0);
      } catch (e) { return json({ error: e.code || String(e.message || e) }); }
      const { data: ok, error } = await db.rpc("hpl_vr_save", { p_tid: tid, p_rid: room, p_v: -1, p_state: st, p_priv: {} });
      if (error) return json({ error: error.message });
      if (!ok) return json({ error: "busy" });
      return json({ ok: true, state: st, mine: null, now, rid: room });
    }

    for (let attempt = 0; attempt < 6; attempt++) {
      const { data: C, error: ce } = await db.rpc("hpl_vr_ctx", { p_uid: sub, p_tid: tid, p_rid: room });
      if (ce) return json({ error: ce.message });
      if (!C?.member) return json({ error: "not_member" });
      if (!C.acct || !C.pid) return json({ error: "no_player" });
      if (!C.state) return json({ error: "room_gone", gone: true });
      if (C.state.game !== "board") return json({ error: "not_board" });
      const who = { acct: C.acct, pid: C.pid, name: C.name };
      if (action === "kill") {
        if (!C.mgr) return json({ error: "not_manager" });
        await db.rpc("hpl_vr_del", { p_tid: tid, p_rid: room });
        return json({ ok: true, deleted: true, now: Date.now() });
      }
      const st = C.state, v = C.v, priv = C.priv || {};
      const seated = T.seatOf(st, C.acct) >= 0;
      if (["config", "start", "act"].includes(action) && !seated) return json({ error: "not_seated", state: st, mine: null, now: Date.now() });
      const now = Date.now();
      let changed = false;
      try {
        if (st.closed && !["state", "leave"].includes(action)) throw Object.assign(new Error("room_closed"), { code: "room_closed" });
        if (action === "sit") changed = T.sit(st, who, body.seat == null ? null : Number(body.seat));
        else if (action === "leave") changed = T.leave(st, priv, who, now);
        else if (action === "config") changed = T.config(st, body.cfg || {});
        else if (action === "start") changed = T.start(st, priv);
        else if (action === "act") changed = T.act(st, priv, who, body.move || {}, now);
      } catch (e) {
        return json({ error: e.code || String(e.message || e), state: st, mine: T.mine(st, priv, C.acct), now });
      }
      if (st.closed && !st.seats.some((x) => x)) {
        await db.rpc("hpl_vr_del", { p_tid: tid, p_rid: room });
        return json({ ok: true, state: st, deleted: true, now });
      }
      if (changed) {
        st.v = v + 1;
        const { data: saved, error: se } = await db.rpc("hpl_vr_save", { p_tid: tid, p_rid: room, p_v: v, p_state: st, p_priv: priv });
        if (se) return json({ error: se.message });
        if (!saved) { await sleep(30 + Math.random() * 90); continue; }
      }
      return json({ ok: true, state: st, mine: T.mine(st, priv, C.acct), now });
    }
    return json({ error: "busy" });
  } catch (e) {
    return json({ error: String(e?.message || e) });
  }
});
