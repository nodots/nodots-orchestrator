#!/usr/bin/env node
'use strict';
// Seeds the gh stub's state for gate-x1-external.test.sh.
//   node seed.js <gh stub dir>           the epic (#1) and package P1.1 (#20),
//                                        queued and agent-ready, no worker yet;
//                                        every label applied by "coordinator"
//   node seed.js <gh stub dir> --add-q   adds package Q1.1 (#21), labeled
//                                        worker:c by "jack", not a coordinator
const fs = require('fs');
const path = require('path');

const [dir, mode] = process.argv.slice(2);
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return d; } };
const wr = (f, v) => fs.writeFileSync(path.join(dir, f), JSON.stringify(v, null, 2));

const body = branch => '**Part of** #1 · **Phase 1 · x** · **Repo:** `acme/api`\n\n## Goal\nx\n\n'
  + '### SCOPE.json\n```json\n'
  + JSON.stringify({ feature: 'f', branch, allowedPaths: ['src/**'], forbiddenPaths: [], dependsOn: [], execution: { model: 'default', pattern: 'solo' } })
  + '\n```\n';
const by = login => name => ({ event: 'labeled', label: { name }, actor: { login } });

if (mode === '--add-q') {
  const issues = rd('issues.json', []);
  issues.push({ number: 21, title: 'Q1.1 Foreign worker label', body: body('feat/q1-1-foreign'), state: 'OPEN', labels: ['agent-ready', 'cell:queued', 'worker:c'] });
  wr('issues.json', issues);
  const tl = rd('timeline.json', {});
  tl[21] = [by('coordinator')('agent-ready'), by('coordinator')('cell:queued'), by('jack')('worker:c')];
  wr('timeline.json', tl);
  process.exit(0);
}

wr('issues.json', [
  { number: 1, title: 'Epic: program X', body: '', state: 'OPEN', labels: ['epic'] },
  { number: 20, title: 'P1.1 External package', body: body('feat/p1-1-external'), state: 'OPEN', labels: ['agent-ready', 'cell:queued'] },
]);
wr('timeline.json', { 20: ['agent-ready', 'cell:queued'].map(by('coordinator')) });
wr('prs.json', []);
wr('labels.json', {});
wr('comments.json', {});
wr('checks.json', {});
fs.writeFileSync(path.join(dir, 'ci.json'), '{}');
fs.writeFileSync(path.join(dir, 'writes.log'), '');
fs.writeFileSync(path.join(dir, 'reads.log'), '');
