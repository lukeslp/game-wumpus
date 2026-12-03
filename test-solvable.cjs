/* node test-solvable.cjs [--seeds N] [--out failures.json]
 * Every cave the game deals must be a fair hunt: a real dodecahedron, six
 * different rooms for the player, the Wumpus, two pits and two bat colonies,
 * a way to win, clues that tell the truth, and an ending that matches what
 * happened. app.js runs unchanged inside a node:vm context against a small
 * stand-in for the page built from index.html. Math.random is replaced by a
 * seeded source, so game N is the same cave every time, and the test can
 * also hand the page chosen numbers to steer a bat flight, a ricochet or the
 * Wumpus. Every move goes through the page's own listeners (New Cavern, the
 * Move and Aim chips, a click on a room, W A S, Shoot, Clear).
 *
 * The rules are restated here from the README and the Field Brief, sharing
 * no code with app.js: for a state and an action, my model lists every
 * ending the rules allow, and the page's result must be one of them.
 *
 *   - the cave: 20 rooms, three different neighbors each, every tunnel
 *     two-way, all connected, and the same shape as a dodecahedron I build
 *     from its corner coordinates. The map drawing has no crossing tunnels;
 *   - N dealt caves (New Cavern with seeds 1 to N, plus the cave dealt on
 *     page load): six different rooms, five arrows, nothing revealed but the
 *     start room, the game not over;
 *   - winnable: a search over the page's own moves and shots, with the
 *     random numbers chosen by the search, must reach Victory. It tries
 *     shots shortest first, so the win it finds must be as long as the
 *     distance to the Wumpus in my own copy of the cave;
 *   - endings: that shot wins; a shot that passes no Wumpus does not, nor
 *     one that ends in a room next to the Wumpus; a walk
 *     into the Wumpus or a pit loses; after five misses no arrow is left and
 *     the game is not won (the game text does not say what an empty quiver
 *     means, so either a loss or a game that goes on is accepted, and the
 *     run says which it saw); a hit with the last arrow still wins;
 *   - bats: a flight ends in a room the rules allow, a forced chain of
 *     bat-to-bat flights stops after ten, in the room the tenth flight
 *     reaches, and the game plays on afterwards;
 *   - ricochets: "If a target room isn't adjacent to the arrow's current
 *     position, the arrow ricochets into a random neighbor", checked with
 *     each of the three numbers the page can draw, from every room;
 *   - clues: on every state the test passes through, the marks on each
 *     revealed room and the lines written after a move are true (stench for
 *     the Wumpus next door, breeze for a pit, flutter for bats);
 *   - a seeded random game of up to 40 actions per cave, legal and not,
 *     with the model checking every result, the counters shown on the page,
 *     and that nothing changes once the game is over;
 *   - save and load: a saved state comes back field for field, and play
 *     from the loaded state matches play from the original. The page loads
 *     its save manager from /games/shared/save-state.js, which is not in
 *     this repository; the stand-in here stores what that library documents
 *     (JSON, with a Set written as {"__type":"Set","data":[...]});
 *   - W, A and S move to the first, second and third neighbor;
 *   - the same seed deals the same cave in a second process, and over 200
 *     or more seeds the player starts in every room and the Wumpus lives in
 *     every room; a run that never reached a bat ride, a walk into a hazard,
 *     a miss, a Wumpus move or a save fails.
 *
 * It also counts, over every possible deal, how often the start room gives
 * no provably safe way out. The default N is 1000. The full audit ran
 * --seeds 20000. Nothing in app.js reads the date. */
'use strict';
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const HERE = __dirname;
const APP_SRC = fs.readFileSync(path.join(HERE, 'app.js'), 'utf8');
const HTML_SRC = fs.readFileSync(path.join(HERE, 'index.html'), 'utf8');

// Seeds that always run, whatever --seeds says: [seed, why].
const REGRESSION = [];

function argValue(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
}
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- a stand-in for the page ---------- */
class FakeClassList {
  constructor(set) { this.set = set; }
  add(...names) { for (const n of names) this.set.add(n); }
  remove(...names) { for (const n of names) this.set.delete(n); }
  contains(n) { return this.set.has(n); }
  toggle(n, on) { const want = on === undefined ? !this.set.has(n) : Boolean(on); if (want) this.set.add(n); else this.set.delete(n); return want; }
}
class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.parent = null; this.children = []; this.attrs = {}; this.dataset = {}; this.listeners = {}; this.style = {};
    this.classes = new Set(); this.classList = new FakeClassList(this.classes);
    this.id = ''; this.textContent = ''; this.html = ''; this.disabled = false; this.type = '';
  }
  get className() { return [...this.classes].join(' '); }
  set className(v) { this.classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => this.classes.add(x)); }
  get innerHTML() { return this.html; }
  set innerHTML(v) { this.children.forEach((c) => { c.parent = null; }); this.children = []; this.html = String(v); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(child) { if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1); child.parent = this; this.children.push(child); return child; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  // A disabled button gives no click, as in a browser.
  fire(type, extra) {
    if (type === 'click' && this.disabled) return null;
    const event = Object.assign({ type, target: this, preventDefault() {} }, extra);
    (this.listeners[type] || []).forEach((fn) => fn(event));
    return event;
  }
  matches(sel) {
    const m = /^\.([\w-]+)$/.exec(sel);
    if (!m) throw new Error('selector not supported by the stand-in page: ' + sel);
    return this.classes.has(m[1]);
  }
  closest(sel) { for (let n = this; n; n = n.parent) if (n.matches(sel)) return n; return null; }
  querySelector(sel) {
    for (const c of this.children) { if (c.matches(sel)) return c; const deep = c.querySelector(sel); if (deep) return deep; }
    return null;
  }
}

// The save manager the page expects from /games/shared/save-state.js, which
// lives outside this repository. This stand-in keeps to that library's
// documented storage format and runs inside the page's own context.
const SAVE_STANDIN = `
class SaveStateManager {
  constructor(gameId) { this.key = 'game_save_' + gameId; }
  save(state) {
    const plain = JSON.parse(JSON.stringify(state, (k, v) =>
      v instanceof Set ? { __type: 'Set', data: [...v] } : v instanceof Map ? { __type: 'Map', data: [...v] } : v));
    localStorage.setItem(this.key, JSON.stringify({ state: plain, meta: { savedAt: 'test', version: '1.0' } }));
    return true;
  }
  load() {
    const raw = localStorage.getItem(this.key);
    if (!raw) return null;
    const data = JSON.parse(raw);
    data.state = JSON.parse(JSON.stringify(data.state), (k, v) =>
      v && v.__type === 'Set' && Array.isArray(v.data) ? new Set(v.data)
        : v && v.__type === 'Map' && Array.isArray(v.data) ? new Map(v.data) : v);
    return data;
  }
  hasSave() { return localStorage.getItem(this.key) !== null; }
}
function createSaveUI(manager, getState, setState, container) {
  globalThis.__save = () => manager.save(getState());
  globalThis.__load = () => { const data = manager.load(); if (data) setState(data.state); return Boolean(data); };
  return {};
}
// Copy a plain snapshot into this context, with real Sets, for setGameState.
globalThis.__thaw = (s) => ({ ...s, visited: new Set(s.visited), pits: new Set(s.pits), bats: new Set(s.bats), log: s.log.map((e) => ({ ...e })), shotPath: [...s.shotPath] });
`;

function openPage(seed) {
  const nodes = [];
  const html = HTML_SRC.replace(/<!--[\s\S]*?-->/g, '').replace(/<script[\s\S]*?<\/script>/g, '');
  for (const m of html.matchAll(/<([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:\s*=\s*"[^"]*")?)*)\s*\/?>/g)) {
    const node = new FakeNode(m[1]);
    for (const a of m[2].matchAll(/([\w-]+)(?:\s*=\s*"([^"]*)")?/g)) {
      const [, key, val = ''] = a;
      if (key === 'id') node.id = val;
      else if (key === 'class') node.className = val;
      else if (key === 'type') node.type = val;
      else if (key.startsWith('data-')) node.dataset[key.slice(5)] = val;
      else node.attrs[key] = val;
    }
    nodes.push(node);
  }
  const docListeners = {};
  const store = {};
  let uuid = 0;
  const rand = { queue: [], next: rng(seed), calls: 0 };
  const doc = {
    getElementById: (id) => nodes.find((n) => n.id === id) || null,
    querySelector: (sel) => (/^\w+$/.test(sel) ? nodes.find((n) => n.tagName === sel.toUpperCase()) : nodes.find((n) => n.matches(sel))) || null,
    querySelectorAll: (sel) => nodes.filter((n) => n.matches(sel)),
    createElement: (tag) => new FakeNode(tag),
    createElementNS: (ns, tag) => new FakeNode(tag),
    addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); },
  };
  const sandbox = {
    document: doc,
    console: { log() {}, error() {}, warn() {} },
    crypto: { randomUUID: () => `id-${++uuid}` },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext('Math', ctx).random = () => { rand.calls++; return rand.queue.length ? rand.queue.shift() : rand.next(); };
  vm.runInContext(SAVE_STANDIN, ctx);
  vm.runInContext(APP_SRC, ctx, { filename: path.join(HERE, 'app.js') });

  const get = (expr) => vm.runInContext(expr, ctx);
  const live = get('state');
  const chip = (mode) => doc.querySelectorAll('.chip').find((b) => b.dataset.mode === mode);
  const page = {
    ctx, doc, rand, store, get, live,
    graph: JSON.parse(JSON.stringify(get('GRAPH'))),
    positions: JSON.parse(JSON.stringify(get('ROOM_POSITIONS'))),
    el: (id) => doc.getElementById(id),
    roomNode: (room) => get('roomNodes').get(room),
    // A plain copy of everything the page keeps about the game.
    snap() {
      return {
        mode: live.mode, arrowCount: live.arrowCount, turnCount: live.turnCount, visited: [...live.visited],
        player: live.player, wumpus: live.wumpus, pits: [...live.pits], bats: [...live.bats],
        log: live.log.map((e) => ({ ...e })), shotPath: [...live.shotPath], gameOver: live.gameOver, outcome: live.outcome,
      };
    },
    // Put a snapshot back through the page's own load function.
    restore(s) { get('setGameState')(get('__thaw')(s)); },
    newGame(s) { rand.queue = []; rand.next = rng(s); rand.calls = 0; page.el('restart').fire('click'); },
    // The next numbers Math.random will return; anything left over from before is dropped.
    force(...values) { rand.queue = values; },
    mode(m) { if (live.mode !== m) chip(m).fire('click'); },
    click(room) { page.el('rooms-layer').fire('click', { target: page.roomNode(room).children[0] }); },
    move(room) { page.mode('move'); page.click(room); },
    key(k) { (docListeners.keydown || []).forEach((fn) => fn({ key: k, preventDefault() {} })); },
    shoot(rooms) { page.mode('shoot'); page.el('clear-shot').fire('click'); rooms.forEach((r) => page.click(r)); page.el('fire-shot').fire('click'); },
    save: () => get('__save')(),
    load: () => get('__load')(),
  };
  return page;
}

/* ---------- the cave, my own way ---------- */
// A dodecahedron from its corners: (±1, ±1, ±1) and the three turns of
// (0, ±1/φ, ±φ). Two corners share an edge when they are 2/φ apart.
function dodecahedron() {
  const f = (1 + Math.sqrt(5)) / 2, pts = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) pts.push([x, y, z]);
  for (const a of [-1 / f, 1 / f]) for (const b of [-f, f]) { pts.push([0, a, b]); pts.push([a, b, 0]); pts.push([b, 0, a]); }
  const want = (2 / f) ** 2, adj = pts.map(() => []);
  for (let i = 0; i < pts.length; i++) for (let j = 0; j < pts.length; j++) {
    if (i === j) continue;
    const d = pts[i].reduce((s, v, k) => s + (v - pts[j][k]) ** 2, 0);
    if (Math.abs(d - want) < 1e-9) adj[i].push(j);
  }
  return adj;
}
// Is the cave the same shape as the reference? Returns a room-to-corner map or null.
function sameShape(G, rooms, ref) {
  const map = new Map(), used = new Set();
  const fits = (room, corner) => {
    for (const [r2, c2] of map) if (G[room].includes(r2) !== ref[corner].includes(c2)) return false;
    return true;
  };
  const place = (i) => {
    if (i === rooms.length) return true;
    const room = rooms[i];
    for (let c = 0; c < ref.length; c++) {
      if (used.has(c) || !fits(room, c)) continue;
      map.set(room, c); used.add(c);
      if (place(i + 1)) return true;
      map.delete(room); used.delete(c);
    }
    return false;
  };
  return place(0) ? map : null;
}
function distances(G, from) {
  const dist = { [from]: 0 }, queue = [from];
  for (let i = 0; i < queue.length; i++) for (const n of G[queue[i]]) if (!(n in dist)) { dist[n] = dist[queue[i]] + 1; queue.push(n); }
  return dist;
}
// A shortest chain of rooms from a to b, not counting a.
function route(G, a, b, avoid = new Set()) {
  const prev = { [a]: null }, queue = [a];
  for (let i = 0; i < queue.length; i++) {
    if (queue[i] === b) { const out = []; for (let r = b; r !== a; r = prev[r]) out.unshift(r); return out; }
    for (const n of G[queue[i]]) if (!(n in prev) && (n === b || !avoid.has(n))) { prev[n] = queue[i]; queue.push(n); }
  }
  return null;
}
function crosses(p, q, r, s) {
  const side = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const d1 = side(p, q, r), d2 = side(p, q, s), d3 = side(r, s, p), d4 = side(r, s, q);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/* ---------- the rules, my own way ---------- */
// A state for the model: { player, wumpus, pits:Set, bats:Set, arrows }.
// Each function returns the set of endings the rules allow, written as
// "player|wumpus|arrows|Exploring or Victory or Doomed".
const ending = (player, wumpus, arrows, how) => `${player}|${wumpus}|${arrows}|${how}`;
function afterWalk(G, s, room, flights) {
  const out = new Set();
  const deadly = (r) => r === s.wumpus || s.pits.has(r);
  if (deadly(room)) { out.add(ending(room, s.wumpus, s.arrows, 'Doomed')); return out; }
  if (!s.bats.has(room)) { out.add(ending(room, s.wumpus, s.arrows, 'Exploring')); return out; }
  // "bats who will whisk you elsewhere": any room at all, with that room's
  // own danger. Only a chain cut short after ten flights can end among bats.
  for (const r of Object.keys(G).map(Number)) {
    if (deadly(r)) out.add(ending(r, s.wumpus, s.arrows, 'Doomed'));
    else if (!s.bats.has(r) || flights >= 10) out.add(ending(r, s.wumpus, s.arrows, 'Exploring'));
  }
  return out;
}
function afterShot(G, s, rooms) {
  const out = new Set(), left = s.arrows - 1;
  (function fly(at, i) {
    if (i === rooms.length) {
      // "Miss, and the Wumpus might relocate": it stays or steps next door.
      // With the last arrow gone the rules as written allow the game to end or go on.
      for (const w of [s.wumpus, ...G[s.wumpus]]) {
        out.add(ending(s.player, w, left, w === s.player ? 'Doomed' : 'Exploring'));
        if (left === 0) out.add(ending(s.player, w, left, 'Doomed'));
      }
      return;
    }
    for (const next of G[at].includes(rooms[i]) ? [rooms[i]] : G[at]) {
      if (next === s.wumpus) out.add(ending(s.player, s.wumpus, left, 'Victory'));
      else if (next === s.player) out.add(ending(s.player, s.wumpus, left, 'Doomed'));
      else fly(next, i + 1);
    }
  })(s.player, 0);
  return out;
}
const cuesAt = (G, s, room) => ({
  stench: G[room].includes(s.wumpus),
  breeze: G[room].some((n) => s.pits.has(n)),
  flutter: G[room].some((n) => s.bats.has(n)),
});
const modelOf = (snap) => ({ player: snap.player, wumpus: snap.wumpus, pits: new Set(snap.pits), bats: new Set(snap.bats), arrows: snap.arrowCount });
const endingOf = (snap) => ending(snap.player, snap.wumpus, snap.arrowCount, snap.gameOver ? snap.outcome : 'Exploring');
const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/* ---------- the run ---------- */
if (process.argv.includes('--deal-digest')) {
  const n = Number(argValue('--deal-digest', 0)), page = openPage(0), hash = crypto.createHash('sha256');
  for (let seed = 1; seed <= n; seed++) { page.newGame(seed); const s = page.snap(); hash.update([seed, s.player, s.wumpus, s.pits, s.bats].join('|') + '\n'); }
  process.stdout.write(hash.digest('hex'));
  process.exit(0);
}

const N = Number(argValue('--seeds', 1000));
const OUT = argValue('--out', null);
const failures = [];
const started = Date.now();
let checked = 0;
const fail = (where, why, extra) => { failures.push({ where, why, ...extra }); console.log(`  FAIL ${where}: ${why}`); };

const page = openPage(0);
const loadDeal = page.snap(); // the cave startGame dealt when app.js loaded
const G = page.graph, ROOMS = Object.keys(G).map(Number);
console.log('Promises: README "20 rooms, each connected to exactly three neighbors" / "one Wumpus, two bottomless pits, and two colonies of super bats" /');
console.log('          "If a target room isn\'t adjacent to the arrow\'s current position, the arrow ricochets into a random neighbor. Hit the Wumpus and you win."');

// the cave
{
  checked++;
  const where = 'cave';
  if (!sameSet(ROOMS, Array.from({ length: 20 }, (_, i) => i + 1))) fail(where, `rooms are ${ROOMS.join(',')}, not 1 to 20`);
  for (const r of ROOMS) {
    const n = G[r];
    if (n.length !== 3 || new Set(n).size !== 3 || n.includes(r) || n.some((x) => !ROOMS.includes(x))) fail(where, `room ${r} does not have three different neighbors: ${n}`);
    for (const x of n) if (!(G[x] || []).includes(r)) fail(where, `tunnel ${r} to ${x} is one-way`);
  }
  if (Object.keys(distances(G, ROOMS[0])).length !== 20) fail(where, 'not every room can be reached from room 1');
  const shape = failures.length ? null : sameShape(G, ROOMS, dodecahedron());
  if (!failures.length && !shape) fail(where, 'the cave is not the shape of a dodecahedron');
  const far = Math.max(...ROOMS.map((r) => Math.max(...Object.values(distances(G, r)))));
  if (far !== 5) fail(where, `the two farthest rooms are ${far} apart, not 5`);
  // the drawing
  const P = page.positions, tunnels = [];
  for (const r of ROOMS) for (const x of G[r]) if (r < x) tunnels.push([r, x]);
  if (page.el('cave-lines').children.length !== 30 || page.el('rooms-layer').children.length !== 20) fail(where, `the map has ${page.el('cave-lines').children.length} tunnels and ${page.el('rooms-layer').children.length} rooms, not 30 and 20`);
  for (let i = 0; i < tunnels.length; i++) for (let j = i + 1; j < tunnels.length; j++) {
    const [a, b] = tunnels[i], [c, d] = tunnels[j];
    if (new Set([a, b, c, d]).size === 4 && crosses(P[a], P[b], P[c], P[d])) fail(where, `on the map, tunnel ${a}-${b} crosses tunnel ${c}-${d}`);
  }
  console.log(`  cave: 20 rooms, 30 tunnels, a dodecahedron${shape ? '' : ' (NOT confirmed)'}; the map drawing has no crossings`);
}

// One state's marks on the map and counters, against my own reading of it.
function checkDisplay(where, snap) {
  const s = modelOf(snap);
  for (const r of ROOMS) {
    const node = page.roomNode(r), marks = node.children[1].textContent, shown = snap.visited.includes(r) || snap.gameOver;
    const c = cuesAt(G, s, r);
    const want = !shown ? '' : (c.stench && r !== s.wumpus ? '💀' : '') + (c.breeze && !s.pits.has(r) ? '〰' : '') + (c.flutter && !s.bats.has(r) ? '🦇' : '');
    if (marks !== want) return fail(where, `room ${r} shows "${marks}" but the cave says "${want}"`, { state: snap });
    if (node.classList.contains('wumpus') !== (shown && r === s.wumpus) || node.classList.contains('pit') !== (shown && s.pits.has(r)) || node.classList.contains('bats') !== (shown && s.bats.has(r))) return fail(where, `room ${r} is drawn with the wrong hazard`, { state: snap });
    if (node.classList.contains('player') !== (r === s.player)) return fail(where, `room ${r} is ${r === s.player ? 'not ' : ''}drawn as the player's room`, { state: snap });
  }
  if (page.el('arrow-count').textContent !== snap.arrowCount || page.el('turn-count').textContent !== snap.turnCount || page.el('game-state').textContent !== snap.outcome) return fail(where, 'the arrows, turns or state shown differ from the game', { state: snap });
  return true;
}
// The lines the page writes after a safe step must be the true clues.
function checkSpoken(where, snap) {
  const c = cuesAt(G, modelOf(snap), snap.player);
  const want = [];
  if (c.stench) want.push('You smell a stench.');
  if (c.breeze) want.push('You feel a draft.');
  if (c.flutter) want.push('You hear flapping.');
  if (!want.length) want.push('All is quiet... for now.');
  const got = snap.log.slice(0, want.length).map((e) => e.message).reverse();
  if (got.join('|') !== want.join('|')) return fail(where, `after the step the page wrote "${got.join(' ')}" but the true clues are "${want.join(' ')}"`, { state: snap });
  return true;
}
// Adjacent chains of 1 to 5 rooms from a room, shortest first.
function chains(from) {
  const out = [];
  let level = [[from]];
  for (let len = 1; len <= 5; len++) {
    const next = [];
    for (const c of level) for (const n of G[c[c.length - 1]]) next.push([...c, n]);
    next.forEach((c) => out.push(c.slice(1)));
    level = next;
  }
  return out;
}
const CHAINS = Object.fromEntries(ROOMS.map((r) => [r, chains(r)]));
const drawFor = (list, item) => (list.indexOf(item) + 0.5) / list.length;

const info = { emptyQuiverEnds: 0, emptyQuiverGoesOn: 0, nearShots: 0, starts: new Set(), lairs: new Set(), quiet: 0, shotLengths: [0, 0, 0, 0, 0, 0], walkedIntoWumpus: 0, walkedIntoPit: 0, batRides: 0, soakActions: 0, saves: 0, ricochets: [0, 0, 0], wumpusMoved: 0, misses: 0, noSafeWalk: 0 };

function checkDeal(seed, isLoadDeal) {
  const where = isLoadDeal ? 'the cave dealt on page load (seed 0)' : `game seed ${seed}`;
  if (isLoadDeal) page.restore(loadDeal); else page.newGame(seed);
  checked++;
  const deal = page.snap(), s = modelOf(deal);
  const six = [deal.player, deal.wumpus, ...deal.pits, ...deal.bats];
  if (deal.pits.length !== 2 || deal.bats.length !== 2 || new Set(six).size !== 6 || six.some((r) => !ROOMS.includes(r))) return fail(where, `the player, Wumpus, pits and bats are not six different rooms: ${six.join(',')}`, { deal });
  if (deal.arrowCount !== 5 || deal.turnCount !== 0 || deal.gameOver || deal.outcome !== 'Exploring' || deal.mode !== 'move' || deal.shotPath.length || !sameSet(deal.visited, [deal.player])) return fail(where, 'a new game does not start with five arrows, no turns, Move mode and only the start room revealed', { deal });
  if (!checkDisplay(where, deal)) return;
  const dist = distances(G, deal.player);
  info.starts.add(deal.player); info.lairs.add(deal.wumpus);
  if (!Object.values(cuesAt(G, s, deal.player)).some(Boolean)) info.quiet++;

  // winnable: breadth-first over the page's own actions, numbers chosen here
  let win = null, tried = 0;
  search: {
    let frontier = [{ snap: deal, line: [] }];
    const seen = new Set([`${deal.player}|${deal.wumpus}|5`]);
    for (let depth = 1; depth <= 3; depth++) {
      const next = [];
      for (const node of frontier) {
        for (const rooms of CHAINS[node.snap.player]) {
          page.restore(node.snap); page.force(0); page.shoot(rooms); tried++;
          const after = page.snap();
          if (after.gameOver && after.outcome === 'Victory') { win = [...node.line, { shoot: rooms }]; break search; }
        }
        for (const room of G[node.snap.player]) {
          page.restore(node.snap); page.force(); page.move(room); tried++;
          const after = page.snap(), k = `${after.player}|${after.wumpus}|${after.arrowCount}`;
          if (!after.gameOver && !seen.has(k)) { seen.add(k); next.push({ snap: after, line: [...node.line, { move: room }] }); }
        }
      }
      frontier = next;
    }
  }
  if (!win) return fail(where, `no win found in ${tried} tries over the page's moves and shots`, { deal });
  const shot = win[win.length - 1].shoot;
  if (win.length !== 1 || shot.length !== dist[deal.wumpus] || shot[shot.length - 1] !== deal.wumpus) return fail(where, `the shortest win found is ${JSON.stringify(win)} but the Wumpus is ${dist[deal.wumpus]} rooms away`, { deal });
  info.shotLengths[shot.length]++;
  const won = page.snap();
  if (won.arrowCount !== 4 || won.turnCount !== 1 || won.player !== deal.player) return fail(where, 'the winning shot did not cost one arrow and one turn', { deal });
  if (!checkDisplay(`${where} after the win`, won)) return;
  // nothing happens after the end
  for (const act of [() => page.move(G[won.player][0]), () => page.key('w'), () => page.shoot([G[won.player][0]]), () => { page.mode('shoot'); page.click(1); }]) {
    act();
    const now = page.snap();
    if (now.player !== won.player || now.arrowCount !== won.arrowCount || now.turnCount !== won.turnCount || now.outcome !== 'Victory' || now.shotPath.length) return fail(where, 'the game changed after it was won', { deal });
  }

  // a shot that passes no Wumpus does not win; the Wumpus held still
  const missPath = CHAINS[deal.player].find((c) => !c.includes(deal.wumpus) && !c.includes(deal.player));
  if (missPath) {
    page.restore(deal); page.force(0); page.shoot(missPath);
    const after = page.snap();
    if (endingOf(after) !== ending(deal.player, deal.wumpus, 4, 'Exploring') || after.turnCount !== 1) return fail(where, `a shot through ${missPath.join(',')} that misses the Wumpus in ${deal.wumpus} ended as ${endingOf(after)}`, { deal });
    // the Wumpus made to walk: each neighbor in turn
    G[deal.wumpus].forEach((to, i) => {
      page.restore(deal); page.force(0.75, (i + 0.5) / 3); page.shoot(missPath);
      const a = page.snap(), want = ending(deal.player, to, 4, to === deal.player ? 'Doomed' : 'Exploring');
      if (endingOf(a) !== want) fail(where, `after a miss with the Wumpus sent from ${deal.wumpus} to ${to} the game is ${endingOf(a)}, expected ${want}`, { deal });
      else checkDisplay(`${where} after the Wumpus moved`, a);
    });
  }

  // a shot that ends next to the Wumpus, without entering its room, misses
  for (const near of G[deal.wumpus]) {
    if (near === deal.player) continue;
    const way = route(G, deal.player, near, new Set([deal.wumpus, deal.player]));
    if (!way || way.length > 5) continue;
    page.restore(deal); page.force(0); page.shoot(way);
    if (endingOf(page.snap()) !== ending(deal.player, deal.wumpus, 4, 'Exploring')) return fail(where, `a shot through ${way.join(',')}, ending next to the Wumpus in ${deal.wumpus}, ended as ${endingOf(page.snap())}`, { deal });
    info.nearShots++;
  }

  // walking into the Wumpus and into each pit, by a hazard-free path where one exists
  const hazards = new Set([deal.wumpus, ...deal.pits, ...deal.bats]);
  for (const target of [deal.wumpus, ...deal.pits]) {
    const way = route(G, deal.player, target, hazards);
    if (!way) continue;
    page.restore(deal);
    let ok = true;
    way.forEach((room, i) => {
      if (!ok) return;
      page.rand.calls = 0; page.force();
      if (i % 2) page.key('was'[G[page.live.player].indexOf(room)]); else page.move(room);
      const a = page.snap(), last = i === way.length - 1;
      const want = ending(room, deal.wumpus, 5, last ? 'Doomed' : 'Exploring');
      if (endingOf(a) !== want || a.turnCount !== i + 1 || page.rand.calls) { ok = false; fail(where, `walking ${way.join(',')}: at room ${room} the game is ${endingOf(a)}, expected ${want}`, { deal }); return; }
      if (!checkDisplay(`${where} walking`, a) || (!last && !checkSpoken(`${where} walking`, a))) ok = false;
    });
    if (!ok) return;
    if (target === deal.wumpus) info.walkedIntoWumpus++; else info.walkedIntoPit++;
  }
  if (!G[deal.player].some((r) => !hazards.has(r))) info.noSafeWalk++;

  // bats: every landing room in turn, then a forced chain between the two colonies
  {
    const [b1, b2] = deal.bats, door = G[b1].find((r) => !hazards.has(r));
    if (door !== undefined) {
      const base = { ...deal, player: door, visited: [door] };
      for (const land of ROOMS.filter((r) => r !== b1 && r !== b2)) {
        page.restore(base); page.rand.calls = 0;
        page.force(drawFor(ROOMS.filter((r) => r !== b1), land)); page.move(b1);
        const a = page.snap(), deadly = land === deal.wumpus || deal.pits.includes(land);
        const want = ending(land, deal.wumpus, 5, deadly ? 'Doomed' : 'Exploring');
        if (endingOf(a) !== want || page.rand.calls !== 1 || a.turnCount !== 1) { fail(where, `bats in ${b1} set to drop the player in ${land}: the game is ${endingOf(a)}, expected ${want}`, { deal }); return; }
        if (!checkDisplay(`${where} after bats`, a) || (!deadly && !checkSpoken(`${where} after bats`, a))) return;
        info.batRides++;
      }
      // b1 to b2 to b1 ... for as long as the page keeps asking
      page.restore(base); page.rand.calls = 0;
      page.force(...Array.from({ length: 40 }, (_, i) => (i % 2 ? drawFor(ROOMS.filter((r) => r !== b2), b1) : drawFor(ROOMS.filter((r) => r !== b1), b2))));
      let threw = null;
      try { page.move(b1); } catch (e) { threw = e; }
      const a = page.snap(), flights = page.rand.calls;
      page.rand.queue = [];
      if (threw) return fail(where, `a chain of bat flights threw: ${threw.message}`, { deal });
      // Ten flights from b1 alternate b2, b1, ..., so the tenth lands in b1.
      if (flights !== 10 || a.gameOver || a.player !== b1 || a.turnCount !== 1) return fail(where, `a forced chain of bat flights made ${flights} flights and left the game at ${endingOf(a)}; expected ten flights and the player set down alive in ${b1}`, { deal });
      if (!afterWalk(G, modelOf(base), b1, flights).has(endingOf(a))) return fail(where, 'the end of the bat chain is not an ending my rules allow', { deal });
      // and the game plays on from there
      const out = G[a.player].find((r) => !hazards.has(r));
      if (out !== undefined) { page.force(); page.move(out); const b = page.snap(); if (endingOf(b) !== ending(out, deal.wumpus, 5, 'Exploring') || b.turnCount !== 2) return fail(where, 'after the bat chain the player could not walk on', { deal }); }
    }
  }

  // five misses leave no arrows and no win; a hit with the fifth arrow wins
  if (missPath) {
    page.restore(deal);
    for (let k = 1; k <= 5; k++) {
      page.force(0); page.shoot(missPath);
      const a = page.snap(), want = ending(deal.player, deal.wumpus, 5 - k, 'Exploring');
      if (k === 5 && endingOf(a) === ending(deal.player, deal.wumpus, 0, 'Doomed')) { info.emptyQuiverEnds++; break; }
      if (endingOf(a) !== want) { fail(where, `after ${k} missed arrow(s) the game is ${endingOf(a)}, expected ${want}`, { deal }); return; }
      if (k === 5) {
        info.emptyQuiverGoesOn++;
        page.shoot(missPath);
        if (endingOf(page.snap()) !== want || page.snap().turnCount !== a.turnCount) { fail(where, 'a shot with no arrows left changed the game', { deal }); return; }
      }
    }
    if (!checkDisplay(`${where} out of arrows`, page.snap())) return;
    page.restore(deal);
    for (let k = 1; k <= 4; k++) { page.force(0); page.shoot(missPath); }
    page.force(); page.shoot(shot);
    if (endingOf(page.snap()) !== ending(deal.player, deal.wumpus, 0, 'Victory')) return fail(where, `a hit with the last arrow ended as ${endingOf(page.snap())}`, { deal });
  }

  // a seeded random game, every result checked against the rules
  const rnd = rng(seed * 2654435761 + 17);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  page.restore(deal);
  page.rand.queue = []; page.rand.next = rng(seed + 1000003);
  let saved = null;
  for (let step = 0; step < 40; step++) {
    const before = page.snap(), s0 = modelOf(before), tag = `${where} random game step ${step + 1}`;
    info.soakActions++;
    page.rand.calls = 0;
    let allowed, what;
    const roll = rnd();
    if (before.gameOver) {
      [() => page.move(pick(ROOMS)), () => page.key(pick(['w', 'a', 's'])), () => page.shoot([pick(ROOMS)])][Math.floor(rnd() * 3)]();
      const a = page.snap();
      if (JSON.stringify({ ...a, log: 0, mode: 0 }) !== JSON.stringify({ ...before, log: 0, mode: 0 })) return fail(tag, 'the game changed after it was over', { deal, before });
      break;
    } else if (roll < 0.05) {
      const room = pick(ROOMS.filter((r) => r !== before.player && !G[before.player].includes(r)));
      page.move(room); what = `walk to ${room}, which is not next door`;
      allowed = new Set([endingOf(before)]);
      if (page.snap().turnCount !== before.turnCount) return fail(tag, `${what}: a turn was counted`, { deal, before });
    } else if (roll < 0.65 || before.arrowCount === 0) {
      const room = pick(G[before.player]);
      if (rnd() < 0.2) { page.mode('move'); page.key('was'[G[before.player].indexOf(room)]); } else page.move(room);
      what = `walk to ${room}`;
      allowed = afterWalk(G, s0, room, page.rand.calls);
      const a = page.snap();
      if (a.turnCount !== before.turnCount + 1) return fail(tag, `${what}: the turn count went from ${before.turnCount} to ${a.turnCount}`, { deal, before });
      if (!a.gameOver && !s0.bats.has(room) && !checkSpoken(tag, a)) return;
      if (s0.bats.has(room) && room !== s0.wumpus && !s0.pits.has(room)) { if (page.rand.calls < 1 || page.rand.calls > 10) return fail(tag, `${what}: the bats made ${page.rand.calls} flights`, { deal, before }); } else if (page.rand.calls) return fail(tag, `${what}: a step with no bats drew a random number`, { deal, before });
    } else {
      const rooms = [];
      let at = before.player;
      for (let n = 1 + Math.floor(rnd() * 5); n > 0; n--) { const r = rnd() < 0.7 ? pick(G[at]) : pick(ROOMS); rooms.push(r); if (G[at].includes(r)) at = r; }
      const extra = rnd() < 0.1 ? [pick(ROOMS), pick(ROOMS), pick(ROOMS), pick(ROOMS), pick(ROOMS), pick(ROOMS)] : [];
      page.shoot([...rooms, ...extra]);
      const used = [...rooms, ...extra].slice(0, 5);
      what = `shoot through ${used.join(',')}`;
      allowed = afterShot(G, s0, used);
      const a = page.snap();
      if (a.turnCount !== before.turnCount + 1 || a.shotPath.length) return fail(tag, `${what}: the turn was not counted once or the arrow path was not cleared`, { deal, before });
      // a clean miss is the only time the Wumpus may move; the page says so in its log
      if (a.log.some((e) => e.message === 'Arrow clatters harmlessly.')) { info.misses++; if (a.wumpus !== before.wumpus) info.wumpusMoved++; } else if (a.wumpus !== before.wumpus) return fail(tag, `${what}: the Wumpus moved although the arrow did not miss cleanly`, { deal, before });
    }
    const after = page.snap();
    if (!allowed.has(endingOf(after))) return fail(tag, `${what}: the game is ${endingOf(after)}, which the rules do not allow (allowed: ${[...allowed].slice(0, 8).join(' ')})`, { deal, before });
    if (!sameSet(after.pits, deal.pits) || !sameSet(after.bats, deal.bats)) return fail(tag, `${what}: a pit or a bat colony moved`, { deal, before });
    if (!before.visited.every((r) => after.visited.includes(r)) || !after.visited.includes(after.player) || after.log.length > 7) return fail(tag, `${what}: the revealed rooms or the log went wrong`, { deal, before });
    if (!checkDisplay(tag, after)) return;
    // save here, wander off, load, and compare; then play on twice from the same numbers
    if (!saved && !after.gameOver && rnd() < 0.15) {
      if (rnd() < 0.5) { page.mode('shoot'); page.click(pick(ROOMS)); page.click(pick(ROOMS)); }
      saved = page.snap();
      page.save();
      if (rnd() < 0.5) page.newGame(seed + 77); else { page.mode('move'); page.move(pick(G[page.live.player])); }
      if (!page.load()) return fail(tag, 'load found no save', { deal });
      const back = page.snap();
      if (JSON.stringify(back) !== JSON.stringify(saved)) return fail(tag, 'the loaded game differs from the saved one', { deal, saved, back });
      if (!checkDisplay(`${tag} after load`, back)) return;
      const act = () => { page.rand.queue = [0.9, 0.4, 0.1, 0.8, 0.6]; page.mode('move'); page.move(G[saved.player][1]); page.shoot([G[page.live.player][0], 3]); page.rand.queue = []; const r = page.snap(); r.log.forEach((e) => { e.id = 0; }); return JSON.stringify(r); };
      const fromLoad = act();
      page.restore(saved);
      if (act() !== fromLoad) return fail(tag, 'play after a load differs from play from the saved state', { deal, saved });
      page.restore(saved); page.mode('move');
      info.saves++;
    }
  }
}

// ricochets, from every room: a target that is not next door, each of the three draws
{
  checked++;
  for (const from of ROOMS) {
    const farRooms = ROOMS.filter((r) => r !== from && !G[from].includes(r));
    const target = farRooms[from % farRooms.length];
    for (let i = 0; i < 3; i++) {
      const to = G[from][i], wumpus = to, others = ROOMS.filter((r) => r !== from && r !== wumpus);
      const base = { mode: 'move', arrowCount: 5, turnCount: 0, visited: [from], player: from, wumpus, pits: others.slice(0, 2), bats: others.slice(2, 4), log: [], shotPath: [], gameOver: false, outcome: 'Exploring' };
      for (const aim of [target, from]) {
        page.restore(base); page.rand.calls = 0; page.force((i + 0.5) / 3); page.shoot([aim]);
        const a = page.snap();
        if (endingOf(a) !== ending(from, wumpus, 4, 'Victory') || page.rand.calls !== 1) fail(`ricochet from room ${from} aimed at ${aim}`, `draw ${i + 1} of 3 should send the arrow next door to ${to} and kill the Wumpus there; the game is ${endingOf(a)}`);
        else info.ricochets[i]++;
      }
      // two steps: a ricochet, then a room next to where the arrow went
      const second = G[to].find((r) => r !== from);
      page.restore({ ...base, wumpus: second, pits: ROOMS.filter((r) => ![from, second].includes(r)).slice(0, 2), bats: ROOMS.filter((r) => ![from, second].includes(r)).slice(2, 4) });
      page.force((i + 0.5) / 3); page.shoot([target, second]);
      if (endingOf(page.snap()) !== ending(from, second, 4, 'Victory')) fail(`ricochet from room ${from}`, `after a ricochet to ${to} the arrow should fly on to ${second} next door`);
      // a ricochet back into the archer's own room
      const back = G[to].indexOf(from);
      page.restore({ ...base, wumpus: second });
      page.force((i + 0.5) / 3, (back + 0.5) / 3); page.shoot([target, target === to ? from : to]);
      if (endingOf(page.snap()) !== ending(from, second, 4, 'Doomed')) fail(`ricochet from room ${from}`, `an arrow sent ${from} to ${to} and back into ${from} should strike the player; the game is ${endingOf(page.snap())}`);
    }
  }
  // six rooms asked for: only five are taken
  page.newGame(5); page.mode('shoot'); [1, 2, 3, 4, 5, 6].forEach((r) => page.click(r));
  if (page.snap().shotPath.join() !== '1,2,3,4,5') fail('arrow path', `six rooms clicked gave the path ${page.snap().shotPath}`);
  page.el('clear-shot').fire('click');
  if (page.snap().shotPath.length) fail('arrow path', 'Clear did not empty the path');
}

// W, A and S
{
  checked++;
  for (const room of ROOMS) 'was'.split('').forEach((k, i) => {
    const others = ROOMS.filter((r) => r !== room && !G[room].includes(r));
    page.restore({ mode: 'move', arrowCount: 5, turnCount: 0, visited: [room], player: room, wumpus: others[0], pits: others.slice(1, 3), bats: others.slice(3, 5), log: [], shotPath: [], gameOver: false, outcome: 'Exploring' });
    page.key(k);
    if (page.live.player !== G[room][i]) fail(`key ${k.toUpperCase()} in room ${room}`, `moved to ${page.live.player}, expected neighbor ${i + 1} (${G[room][i]})`);
  });
}

// the smallest and largest numbers Math.random can return
{
  checked++;
  for (const v of [0, 1 - 2 ** -53]) {
    page.rand.queue = Array(12).fill(v); page.el('restart').fire('click'); page.rand.queue = [];
    const d = page.snap(), six = [d.player, d.wumpus, ...d.pits, ...d.bats];
    if (new Set(six).size !== 6 || six.some((r) => !ROOMS.includes(r))) fail(`deal with Math.random always ${v}`, `rooms ${six.join(',')}`);
  }
}

checkDeal(0, true);
const seeds = [...new Set([...REGRESSION.map(([s]) => s), ...Array.from({ length: N }, (_, i) => i + 1)])];
for (const seed of seeds) checkDeal(seed, false);

// save and load keep the mode and a planned shot too
{
  checked++;
  page.newGame(9); page.mode('shoot'); page.click(4); page.click(7);
  const kept = page.snap();
  page.save(); page.mode('move'); page.load();
  if (JSON.stringify(page.snap()) !== JSON.stringify(kept)) fail('save in Aim mode with a planned shot', 'the loaded game differs from the saved one');
  const lit = page.doc.querySelectorAll('.chip').filter((b) => b.classList.contains('active')).map((b) => b.dataset.mode).join();
  if (lit !== 'shoot') console.log(`  note: after loading a game saved in Aim mode the game is in Aim mode but the highlighted chip is "${lit}" (setGameState does not refresh the chips)`);
}

// the same seeds in a second process
{
  checked++;
  const n = Math.min(N, 500), hash = crypto.createHash('sha256');
  for (let seed = 1; seed <= n; seed++) { page.newGame(seed); const s = page.snap(); hash.update([seed, s.player, s.wumpus, s.pits, s.bats].join('|') + '\n'); }
  const other = execFileSync(process.execPath, [__filename, '--deal-digest', String(n)], { encoding: 'utf8' });
  if (other !== hash.digest('hex')) fail('determinism', `seeds 1 to ${n} dealt different caves in a second process`);
}

// every possible deal: what the start room tells the player
{
  let total = 0, quiet = 0, deadlyNear = 0, walled = 0, batsOnly = 0, tooFar = 0;
  for (const p of ROOMS) {
    const rest = ROOMS.filter((r) => r !== p), near = new Set(G[p]), dist = distances(G, p);
    for (const w of rest) {
      if (dist[w] > 5) tooFar++;
      const r2 = rest.filter((r) => r !== w);
      for (let i = 0; i < r2.length; i++) for (let j = i + 1; j < r2.length; j++) {
        const deadly = (near.has(w) ? 1 : 0) + (near.has(r2[i]) ? 1 : 0) + (near.has(r2[j]) ? 1 : 0);
        const r3 = r2.filter((r, k) => k !== i && k !== j);
        let withBats = 0;
        for (let a = 0; a < r3.length; a++) for (let b = a + 1; b < r3.length; b++) if (near.has(r3[a]) || near.has(r3[b])) withBats++;
        const ways = (r3.length * (r3.length - 1)) / 2;
        total += ways;
        if (deadly) deadlyNear += ways; else { quiet += ways - withBats; batsOnly += withBats; }
        if (deadly === 3) walled += ways;
      }
    }
  }
  const pct = (n) => ((100 * n) / total).toFixed(2) + '%';
  if (tooFar) fail('every possible deal', `${tooFar} player and Wumpus placements are more than five rooms apart, out of reach of one arrow`);
  console.log(`  every possible deal (${total}): the Wumpus is always within one five-room shot, so every deal can be won and none is lost before the first action.`);
  console.log(`    start room quiet, all three exits safe: ${pct(quiet)}; only bats next door: ${pct(batsOnly)}; a pit or the Wumpus next door, clue shown, exit not known: ${pct(deadlyNear)}; all three exits deadly: ${pct(walled)}`);
}

// the run itself must have reached what it claims to check
if (N >= 200) {
  checked++;
  if (info.starts.size !== 20 || info.lairs.size !== 20) fail('deals', `over ${N} seeds the player started in ${info.starts.size} rooms and the Wumpus lived in ${info.lairs.size}; expected all 20 for each`);
  for (const k of ['nearShots', 'walkedIntoWumpus', 'walkedIntoPit', 'batRides', 'misses', 'wumpusMoved', 'saves']) if (!info[k]) fail('coverage', `no case of ${k} was reached in ${N} caves`);
}

const secs = ((Date.now() - started) / 1000).toFixed(1);
const games = seeds.length + 1;
console.log(`  ${games} caves: winning shot of 1/2/3/4/5 rooms in ${info.shotLengths.slice(1).join('/')}; walked into the Wumpus ${info.walkedIntoWumpus} times and into a pit ${info.walkedIntoPit} times; ${info.batRides} bat rides; ${info.soakActions} random actions (${info.misses} clean misses, the Wumpus moved after ${info.wumpusMoved}, ${info.misses ? ((100 * info.wumpusMoved) / info.misses).toFixed(1) : 0}%); ${info.saves} save and load round trips; ${info.nearShots} shots ending next to the Wumpus; ${info.noSafeWalk} caves with no hazard-free exit from the start room`);
console.log(`  after the fifth miss: the game ended in ${info.emptyQuiverEnds} caves and went on, with no arrow left and no way to win, in ${info.emptyQuiverGoesOn}`);
if (OUT) fs.writeFileSync(OUT, JSON.stringify(failures, null, 2) + '\n');
console.log(failures.length ? `${failures.length} failure(s) in ${checked} checks (${games} caves) in ${secs}s` : `solvable: all ${checked} checks passed (${games} caves dealt, each winnable) in ${secs}s`);
process.exit(failures.length ? 1 : 0);
