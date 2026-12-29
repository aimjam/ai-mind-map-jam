// Seats: every AI that is at work now. Their number and kinds are not fixed.
// - A seat is an AI in a built-in terminal, or one outside the app (an editor or another terminal) that called a tool.
// - Its ID is the kind, or the kind with a number (claude, claude-2). The actor of its changes is "ai:<ID>".
// - It works on the map that was on the screen when the user asked it, so that opening another map meanwhile does not
//   move the work there. With an assigned map (map), it always works on that one.
// - The nodes selected at that moment are kept too. The user may select others for the next AI while this one works.
// The kernel owns the seats. This file has no side effects, so that tests can use it.

/** Time without a call after which an AI outside the app counts as gone, if its process cannot be watched. */
export const AWAY_MS = 30 * 60e3;
/** An AI that sends no signal for a new request: a call after this pause counts as one. */
export const NEW_REQUEST_MS = 3 * 60e3;
const BUSY_MS = 3000, ECHO_MS = 800, CALL_BUSY_MS = 20e3;

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };

export function createSeats({ labelOf, screenMap, hasMap, selected = () => [], onChange = () => {}, onEnd = () => {}, alive = pidAlive, now = Date.now }) {
  const seats = new Map(); // ID -> seat
  const asks = new Map(); // Session or process of an AI outside the app -> { map, nodes } of its latest request, until it has a seat
  const actorOf = (id) => (id === 'ai' ? 'ai' : 'ai:' + id);
  const idOf = (actor) => (actor === 'ai' ? 'ai' : String(actor || '').startsWith('ai:') ? actor.slice(3) : null);

  function add(base, props) {
    base = String(base).replace(/[\s:]+/g, '-').slice(0, 50) || 'ai';
    let n = 1;
    while (seats.has(n === 1 ? base : `${base}-${n}`)) n++;
    const id = n === 1 ? base : `${base}-${n}`;
    const seat = { id, actor: actorOf(id), n, kind: base, map: null, askMap: null, askNodes: null, askAt: 0, signaled: false, external: false, startedAt: now(), seenAt: now(), lastInput: 0, lastOutput: 0, typed: 0, busy: false, ended: false, ...props };
    seats.set(id, seat);
    onChange();
    return seat;
  }
  const nameOf = (s) => { const label = String(labelOf(s.kind) || s.kind); return s.n > 1 ? `${label} ${s.n}` : label; };

  /** Map on which the AI works now. */
  function workMap(s) {
    if (!s) return screenMap();
    return [s.map, s.askMap].find((m) => m && hasMap(m)) || screenMap();
  }
  /** The user asked this AI for something: it works on the map that is on the screen now. */
  function ask(s, { signal = false } = {}) {
    if (signal) s.signaled = true;
    const before = workMap(s);
    s.askMap = screenMap(); s.askNodes = { map: s.askMap, ids: [...selected()] }; s.askAt = now(); s.seenAt = now();
    if (workMap(s) !== before) onChange();
  }

  /** Nodes that were selected on this map when the user asked the AI. Without a request on this map: null. */
  const askedNodes = (s, map) => (s?.askNodes && s.askNodes.map === map ? s.askNodes.ids : null);

  /** The AI outside the app that belongs to a session or process, for hooks and the command line. */
  function bySession({ session, parent } = {}) {
    const outside = [...seats.values()].filter((s) => s.external);
    const s = (session && outside.find((x) => x.session === session)) || (parent && outside.find((x) => x.parent === parent)) || null;
    if (s && session) s.session = session; // A conversation that was cleared goes on under a new session
    return s;
  }

  /** The seat of an AI that calls a tool. An AI outside the app gets one with its first call. */
  function caller(actor, client = {}) {
    if (client?.token) {
      const known = [...seats.values()].find((s) => s.token === client.token);
      if (known) { known.seenAt = now(); return known; }
      const s = add(idOf(actor) || 'ai', { external: true, token: client.token, session: client.session || null, parent: client.parent || null, pid: client.pid && alive(client.pid) ? client.pid : null });
      const asked = asks.get(client.session) ?? asks.get(client.parent);
      if (asked) { s.signaled = true; s.askMap = asked.map; s.askNodes = asked; s.askAt = now(); }
      return s;
    }
    const own = client?.session || client?.parent ? bySession(client) : null;
    if (own) { own.seenAt = now(); return own; }
    const id = idOf(actor);
    if (!id) return null;
    const s = seats.get(id) || add(id, { external: true });
    s.seenAt = now();
    return s;
  }
  /** Call before each tool call of an AI: an AI without signals for requests counts as asked after a pause and with get_state. */
  function beforeCall(s, tool) {
    const idle = now() - Math.max(s.lastCall || 0, s.askAt);
    if (!s.askMap || (s.external && !s.signaled && (tool === 'get_state' || idle > NEW_REQUEST_MS))) ask(s);
    s.lastCall = now(); s.seenAt = now();
    if (s.external) setBusy(s, true);
  }
  function setBusy(s, busy) { if (s.busy !== busy) { s.busy = busy; onChange(); } }

  return {
    workMap, askedNodes, ask, caller, beforeCall, bySession, nameOf,
    get: (id) => seats.get(id) || null,
    find: (actor) => seats.get(idOf(actor)) || null,
    /** Open a seat for an AI in a built-in terminal. */
    open: (kind, { map = null } = {}) => add(kind, { map }),
    /** A prompt was sent to an AI outside the app. It may have no seat yet, so remember the map. */
    askFrom(client) {
      const s = bySession(client);
      if (s) { ask(s, { signal: true }); return s; }
      for (const key of [client.session, client.parent]) if (key) { asks.delete(key); asks.set(key, { map: screenMap(), ids: [...selected()] }); }
      while (asks.size > 200) asks.delete(asks.keys().next().value);
      return null;
    },
    /** Assign a map (null: the map of each request, as usual). */
    assign(s, map) { s.map = map || null; if (!map) s.askMap = screenMap(); onChange(); },
    /** The AI itself moves on to another map within the same request. */
    follow(s, map) { s.askMap = map; s.askAt = now(); onChange(); },
    close(id) {
      const s = seats.get(id);
      if (!s) return;
      seats.delete(id);
      onEnd(s); onChange();
    },
    /** Its program ended or starts again. The conversation is gone, so its locks go too. */
    ended(id, ended) { const s = seats.get(id); if (!s) return; if (ended) onEnd(s); s.ended = ended; s.busy = false; s.signaled = false; onChange(); },
    /**
     * Keys typed into a built-in terminal. Enter after typed text or a paste is a new request. This is used for AIs
     * without a hook that announces requests. A lone Enter or a digit answers a question of the AI and is none.
     */
    typed(id, data) {
      const s = seats.get(id);
      if (!s) return;
      s.lastInput = now();
      const pasted = data.includes('\x1b[200~');
      const text = data.replace(/\x1b\[20[01]~/g, '').replace(/\x1b(\[[0-9;?]*[A-Za-z~]|O[A-Za-z])/g, '');
      const enter = !pasted && /\r$/.test(text);
      s.typed += pasted ? 2 : text.replace(/[\x00-\x1f\x7f]/g, '').length;
      if (enter) { if (s.typed >= 2 && !s.signaled) ask(s); s.typed = 0; }
    },
    resized(id) { const s = seats.get(id); if (s) s.lastInput = now(); },
    /** Output of a built-in terminal. Output that is not an echo of typing means that the AI is working. */
    output(id) {
      const s = seats.get(id);
      if (!s || now() - s.lastInput < ECHO_MS) return;
      s.lastOutput = now();
      setBusy(s, true);
    },
    /** Call every few seconds: ends the working state, and removes AIs outside the app that are gone. */
    sweep() {
      for (const s of [...seats.values()]) {
        if (s.external && (s.pid ? !alive(s.pid) : now() - s.seenAt > AWAY_MS)) { this.close(s.id); continue; }
        if (s.busy && now() - (s.external ? s.lastCall || 0 : s.lastOutput) > (s.external ? CALL_BUSY_MS : BUSY_MS)) setBusy(s, false);
      }
    },
    renamed(from, to) { for (const s of seats.values()) { for (const k of ['map', 'askMap']) if (s[k] === from) s[k] = to; if (s.askNodes?.map === from) s.askNodes.map = to; } onChange(); },
    /** After maps disappeared: an assigned map that no longer exists is no assignment. */
    mapsChanged() { let any = false; for (const s of seats.values()) if (s.map && !hasMap(s.map)) { s.map = null; any = true; } if (any) onChange(); },
    /** For the screen and for AI agents. */
    list: () => [...seats.values()].map((s) => ({ id: s.id, kind: s.kind, name: nameOf(s), external: s.external, map: s.map, work: workMap(s), busy: s.busy, ended: s.ended })),
    /** AIs outside the app keep running while the server restarts, so their seats are saved. */
    saved: () => [...seats.values()].filter((s) => s.external && s.token && s.pid).map(({ id, n, kind, map, askMap, askNodes, token, session, parent, pid, signaled }) => ({ id, n, kind, map, askMap, askNodes, token, session, parent, pid, signaled })),
    restore(list) {
      for (const x of Array.isArray(list) ? list : []) {
        if (!x?.id || !x.token || !x.pid || seats.has(x.id) || !alive(x.pid)) continue;
        seats.set(x.id, { actor: actorOf(x.id), askAt: now(), external: true, startedAt: now(), seenAt: now(), lastInput: 0, lastOutput: 0, typed: 0, busy: false, ended: false, ...x });
      }
    },
  };
}
