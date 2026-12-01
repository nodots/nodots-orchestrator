// The dependency graph of one fleet, from GET /api/fleets/:id/packages: its
// packages, and its edges { from, to }, each from a dependency to its dependent.
// Pure functions; the Dependencies view draws what they return.

// buildGraph(packages, edges) -> { packages, byId, edges, up, down, order, depth,
// upstreamOf, downstreamOf }. Throws on two packages with one id, an edge that
// names no package, or a dependency cycle: none has a layout or a critical path.
export function buildGraph(packages, edges) {
  const byId = new Map();
  for (const p of packages) {
    if (typeof p.id !== 'string' || p.id === '') throw new Error(`package #${p.issue} has no id`);
    if (byId.has(p.id)) throw new Error(`two packages have the id ${JSON.stringify(p.id)}`);
    byId.set(p.id, p);
  }
  const index = new Map(packages.map((p, i) => [p.id, i]));
  const up = new Map(packages.map(p => [p.id, []]));
  const down = new Map(packages.map(p => [p.id, []]));
  // A dependsOn that lists one branch twice gives one edge twice; it is one edge.
  const distinct = [];
  const seen = new Set();
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) throw new Error(`edge ${e.from} -> ${e.to} names no package`);
    const key = `${e.from}\n${e.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    distinct.push({ from: e.from, to: e.to });
    up.get(e.to).push(e.from);
    down.get(e.from).push(e.to);
  }

  // Topological order, dependencies first, visiting in package order.
  const order = [];
  const state = new Map();   // id -> 'open' | 'done'
  const stack = [];
  const visit = id => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'open') {
      const cycle = [...stack.slice(stack.indexOf(id)), id];
      throw new Error(`dependency cycle: ${cycle.join(' -> ')}`);
    }
    state.set(id, 'open');
    stack.push(id);
    for (const d of down.get(id)) visit(d);
    stack.pop();
    state.set(id, 'done');
    order.push(id);
  };
  for (const p of packages) visit(p.id);
  order.reverse();

  // Depth: the longest chain of dependencies above a package, merged or not.
  const depth = new Map();
  for (const id of order) depth.set(id, Math.max(-1, ...up.get(id).map(u => depth.get(u))) + 1);

  const reach = (next, from) => {
    const out = new Set();
    const todo = [...next.get(from)];
    while (todo.length) {
      const id = todo.pop();
      if (out.has(id)) continue;
      out.add(id);
      todo.push(...next.get(id));
    }
    return out;
  };

  return {
    packages,
    byId,
    index,
    edges: distinct,
    up,
    down,
    order,
    depth,
    upstreamOf: id => reach(up, id),
    downstreamOf: id => reach(down, id),
  };
}

// a before b in package order, compared position by position.
function earlier(g, a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const d = g.index.get(a[i]) - g.index.get(b[i]);
    if (d !== 0) return d < 0;
  }
  return a.length < b.length;
}

// criticalPath(g) -> [id]: the longest chain of unmerged packages, each a
// dependency of the next, so it ends at the last gate the chain reaches. A
// merged package is done and is on no chain. Equal chains go to the one whose
// packages come first in package order. [] when every package is merged.
export function criticalPath(g) {
  const chain = new Map();
  let best = [];
  for (const id of g.order) {
    if (g.byId.get(id).merged) continue;
    let mine = [id];
    for (const u of g.up.get(id)) {
      if (!chain.has(u)) continue;
      const cand = [...chain.get(u), id];
      if (cand.length > mine.length || (cand.length === mine.length && earlier(g, cand, mine))) mine = cand;
    }
    chain.set(id, mine);
    if (mine.length > best.length || (mine.length === best.length && earlier(g, mine, best))) best = mine;
  }
  return best;
}

// lit(g, id) -> the set a hover over id lights: id, everything upstream and
// everything downstream. null for no hover.
export function lit(g, id) {
  if (id === null || id === undefined) return null;
  return new Set([id, ...g.upstreamOf(id), ...g.downstreamOf(id)]);
}

// litEdges(g, id) -> the set of edges, as `${from}\n${to}`, on a chain through
// id: both ends upstream of id or id itself, or both downstream or id itself.
// An edge from upstream straight to downstream skips id and is not lit. null
// for no hover.
export function litEdges(g, id) {
  if (id === null || id === undefined) return null;
  const up = g.upstreamOf(id);
  const down = g.downstreamOf(id);
  const out = new Set();
  for (const e of g.edges) {
    if ((up.has(e.from) && (e.to === id || up.has(e.to))) || (down.has(e.to) && (e.from === id || down.has(e.from)))) {
      out.add(`${e.from}\n${e.to}`);
    }
  }
  return out;
}

export const NODE_W = 150;
export const NODE_H = 46;
const COL_GAP = 64;
const ROW_GAP = 14;
const PAD = 16;
const BAND_LABEL = 26;
const BAND_GAP = 10;

// layout(g) -> { width, height, bands: [{ phase, label, y, h }], nodes: Map id ->
// { x, y, w, h } }. A column per depth, a band per phase in the order the
// packages first name it, then "No phase"; in a band and a column, package order.
export function layout(g) {
  const phases = [];
  for (const p of g.packages) if (p.phase && !phases.includes(p.phase)) phases.push(p.phase);
  if (g.packages.some(p => !p.phase)) phases.push(null);

  const nodes = new Map();
  const bands = [];
  let y = PAD;
  let maxDepth = 0;
  for (const phase of phases) {
    const rowsAt = new Map();   // depth -> rows used
    for (const p of g.packages) {
      if ((p.phase || null) !== phase) continue;
      const d = g.depth.get(p.id);
      const row = rowsAt.get(d) || 0;
      rowsAt.set(d, row + 1);
      maxDepth = Math.max(maxDepth, d);
      nodes.set(p.id, { x: PAD + d * (NODE_W + COL_GAP), y: y + BAND_LABEL + row * (NODE_H + ROW_GAP), w: NODE_W, h: NODE_H });
    }
    const rows = Math.max(...rowsAt.values());
    const h = BAND_LABEL + rows * (NODE_H + ROW_GAP);
    bands.push({ phase, label: phase || 'No phase', y, h });
    y += h + BAND_GAP;
  }
  return {
    width: PAD * 2 + (maxDepth + 1) * (NODE_W + COL_GAP) - COL_GAP,
    height: y - BAND_GAP + PAD,
    bands,
    nodes,
  };
}

// The SVG path of an edge: from the right side of the dependency's box to the
// left side of the dependent's. A dependent is always a column to the right.
export function edgePath(a, b) {
  const x1 = a.x + a.w;
  const y1 = a.y + a.h / 2;
  const x2 = b.x;
  const y2 = b.y + b.h / 2;
  const dx = (x2 - x1) / 2;
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}
