#!/usr/bin/env node
'use strict';
// stamp-rerun.js <runs.json> <head sha> — pick the Stamp check run to re-run
// when a stamp comment lands on a PR. A comment-triggered run is attached to the
// default branch, so the PR's own pull_request run is the one that must re-run.
// runs.json: the array from `gh run list --workflow "Stamp check"
//   --json databaseId,event,headSha,status,conclusion,createdAt`.
// Prints one line, for the newest pull_request run on <head sha>:
//   rerun <id>  it is completed
//   wait <id>   it is queued or in progress
//   none        there is no such run
// Exit 0 on any of those. Exit 1, with one line naming the problem, on bad input.
const fs = require('fs');

const fail = (msg) => {
  console.error(`stamp-rerun: ${msg}`);
  process.exit(1);
};

const [file, headSha] = process.argv.slice(2);
if (!file || !headSha) fail('usage: stamp-rerun.js <runs.json> <head sha>');

let runs;
try {
  runs = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (err) {
  fail(`cannot read ${file}: ${err.message.split('\n')[0]}`);
}
if (!Array.isArray(runs)) fail(`${file} is not a JSON array of runs`);

const matching = [];
for (const [i, r] of runs.entries()) {
  if (!r || typeof r !== 'object') fail(`run ${i} in ${file} is not an object`);
  if (r.event !== 'pull_request' || r.headSha !== headSha) continue;
  const created = Date.parse(r.createdAt);
  if (!Number.isInteger(r.databaseId)) fail(`run ${i} in ${file} has no integer databaseId`);
  if (Number.isNaN(created)) fail(`run ${r.databaseId} in ${file} has no readable createdAt`);
  if (typeof r.status !== 'string' || !r.status) fail(`run ${r.databaseId} in ${file} has no status`);
  matching.push({ id: r.databaseId, created, status: r.status });
}

if (matching.length === 0) {
  console.log('none');
  process.exit(0);
}
const newest = matching.reduce((a, b) => (b.created > a.created ? b : a));
console.log(`${newest.status === 'completed' ? 'rerun' : 'wait'} ${newest.id}`);
