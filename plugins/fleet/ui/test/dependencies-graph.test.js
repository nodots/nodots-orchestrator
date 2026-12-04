import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { buildGraph, criticalPath, layout, lit, litEdges } from '../src/components/graph/graph.js';

const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tests', 'fixtures', 'ui');
const read = rel => JSON.parse(readFileSync(join(fixtureDir, rel), 'utf8'));

// The fixture fleet's packages and edges, in the shape GET /api/fleets/:id/packages
// returns, read from the fixture's own issues and PRs: the epic's packages (a
// **Part of** #1 line), a dependsOn branch matched to the package on that
// branch, merged by the cell:merged label or a merged PR on the branch.
function fixtureFleet() {
  const issues = read('gh-root/acme__host/issues.json').filter(i => /\*\*Part of\*\* #1\b/.test(i.body));
  const pulls = [...read('gh-root/acme__api/prs.json'), ...read('gh-root/acme__web/prs.json')];
  const rows = issues.map(i => {
    let scope = {};
    try { scope = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(i.body)[1]); } catch { scope = null; }
    const branch = scope ? scope.branch : null;
    const phase = /\*\*(Phase\b[^*\n]*)\*\*/.exec(i.body);
    return {
      id: i.title.split(' ')[0],
      issue: i.number,
      title: i.title,
      status: i.labels.find(l => l.startsWith('cell:')) || null,
      phase: phase ? phase[1].trim() : null,
      branch,
      dependsOn: scope ? scope.dependsOn : [],
      problems: scope ? [] : ['SCOPE.json block is not valid JSON'],
      merged: i.labels.includes('cell:merged') || pulls.some(p => p.headRefName === branch && String(p.state).toUpperCase() === 'MERGED'),
    };
  });
  const byBranch = new Map(rows.filter(r => r.branch).map(r => [r.branch, r]));
  const edges = [];
  for (const r of rows) {
    r.deps = r.dependsOn.map(b => {
      const dep = byBranch.get(b);
      if (dep) edges.push({ from: dep.id, to: r.id });
      return { branch: b, id: dep ? dep.id : null, issue: dep ? dep.issue : null, merged: Boolean(dep && dep.merged) };
    });
  }
  return { packages: rows, edges };
}

const row = (id, over = {}) => ({ id, issue: 0, title: id, status: 'cell:queued', phase: null, merged: false, deps: [], ...over });

test('the critical path of the fixture fleet is the fixture\'s expected chain', () => {
  const { packages, edges } = fixtureFleet();
  expect(edges.length).toBeGreaterThan(0);
  expect(criticalPath(buildGraph(packages, edges))).toEqual(read('critical-path.json').chain);
});

test('a merged package is never on the critical path', () => {
  // A -> B -> C with A merged: the chain is B, C, not A, B, C.
  const g = buildGraph([row('A', { merged: true }), row('B'), row('C')], [{ from: 'A', to: 'B' }, { from: 'B', to: 'C' }]);
  expect(criticalPath(g)).toEqual(['B', 'C']);
});

test('the critical path is the longest unmerged chain, ties to the earliest packages', () => {
  // X -> Y -> Z is longer than W -> Z; two equal chains pick package order.
  const g = buildGraph(
    [row('W'), row('X'), row('Y'), row('Z')],
    [{ from: 'W', to: 'Z' }, { from: 'X', to: 'Y' }, { from: 'Y', to: 'Z' }],
  );
  expect(criticalPath(g)).toEqual(['X', 'Y', 'Z']);
  const tie = buildGraph([row('B'), row('A'), row('C')], [{ from: 'A', to: 'C' }, { from: 'B', to: 'C' }]);
  expect(criticalPath(tie)).toEqual(['B', 'C']);
});

test('every package merged: the critical path is empty', () => {
  const g = buildGraph([row('A', { merged: true }), row('B', { merged: true })], [{ from: 'A', to: 'B' }]);
  expect(criticalPath(g)).toEqual([]);
});

test('a dependency cycle throws, naming the packages in it', () => {
  expect(() => buildGraph([row('A'), row('B'), row('C')], [{ from: 'A', to: 'B' }, { from: 'B', to: 'A' }, { from: 'B', to: 'C' }]))
    .toThrow(/dependency cycle: A -> B -> A/);
});

test('an edge naming no package throws', () => {
  expect(() => buildGraph([row('A')], [{ from: 'A', to: 'Q' }])).toThrow(/edge A -> Q names no package/);
});

test('two packages with one id throw', () => {
  expect(() => buildGraph([row('A'), row('A')], [])).toThrow(/two packages have the id "A"/);
});

test('depth is the longest chain of dependencies above a package, merged or not', () => {
  const { packages, edges } = fixtureFleet();
  const g = buildGraph(packages, edges);
  expect(Object.fromEntries(packages.map(p => [p.id, g.depth.get(p.id)]))).toEqual({
    'P1.1': 0, 'P1.2': 1, 'P1.3': 1, 'P1.4': 1, 'P1.5': 2, 'P1.6': 1,
    'P1.7': 3, 'P1.8': 4, 'P1.9': 0, 'P1.10': 1, 'P1.11': 1, 'P1.12': 1,
  });
});

test('upstream and downstream are transitive', () => {
  const { packages, edges } = fixtureFleet();
  const g = buildGraph(packages, edges);
  expect([...g.upstreamOf('P1.7')].sort()).toEqual(['P1.1', 'P1.2', 'P1.3', 'P1.5']);
  expect([...g.downstreamOf('P1.2')].sort()).toEqual(['P1.5', 'P1.7', 'P1.8']);
  // Every other package but P1.9, whose SCOPE.json cannot be read.
  expect(g.downstreamOf('P1.1').size).toBe(10);
  expect(g.upstreamOf('P1.1').size).toBe(0);
});

test('hovering lights the package, everything upstream and everything downstream', () => {
  const { packages, edges } = fixtureFleet();
  const g = buildGraph(packages, edges);
  expect([...lit(g, 'P1.5')].sort()).toEqual(['P1.1', 'P1.2', 'P1.5', 'P1.7', 'P1.8']);
  expect(lit(g, null)).toBeNull();
});

test('a hover lights the edges on a chain through the package, not one that skips it', () => {
  // A -> X -> B, and A -> B straight: hovering X lights A -> X and X -> B only.
  const g = buildGraph([row('A'), row('X'), row('B'), row('Y')], [
    { from: 'A', to: 'X' }, { from: 'X', to: 'B' }, { from: 'A', to: 'B' }, { from: 'A', to: 'Y' },
  ]);
  expect([...litEdges(g, 'X')].sort()).toEqual(['A\nX', 'X\nB']);
  expect([...litEdges(g, 'B')].sort()).toEqual(['A\nB', 'A\nX', 'X\nB']);
  expect(litEdges(g, null)).toBeNull();
});

test('layout: x by depth, one band per phase in first-seen order, no two boxes overlap', () => {
  const { packages, edges } = fixtureFleet();
  const g = buildGraph(packages, edges);
  const l = layout(g);
  expect(l.bands.map(b => b.phase)).toEqual(['Phase 1 · Core', 'Phase 2 · Features', 'Phase 3 · Release']);
  for (const p of packages) {
    const box = l.nodes.get(p.id);
    const band = l.bands.find(b => b.phase === p.phase);
    expect(box.y, p.id).toBeGreaterThanOrEqual(band.y);
    expect(box.y + box.h, p.id).toBeLessThanOrEqual(band.y + band.h);
  }
  const x = id => l.nodes.get(id).x;
  expect(x('P1.1')).toBeLessThan(x('P1.2'));
  expect(x('P1.2')).toBe(x('P1.3'));
  expect(x('P1.2')).toBeLessThan(x('P1.5'));
  const boxes = [...l.nodes.values()];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      expect(apart, `${i} and ${j} overlap`).toBe(true);
    }
  }
});

test('a package with no phase sits in a "No phase" band after the others', () => {
  const g = buildGraph([row('A'), row('B', { phase: 'Phase 1' })], []);
  expect(layout(g).bands.map(b => b.phase)).toEqual(['Phase 1', null]);
  expect(layout(g).bands[1].label).toBe('No phase');
});
