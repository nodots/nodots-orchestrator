#!/usr/bin/env bash
# Fixture test for the machine-readable cycle summary (U3.1): the body post()
# sends to the epic carries one <!-- fleet-cycle-summary: {json} --> comment a
# reader on another machine can JSON.parse, it stays under 8 KB, and render()
# itself is unchanged.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

SRC="$(cd .. && pwd -P)/src/report.js"
assert_file "$SRC" "report.js exists"

BASE="{cycleId:'c1',at:'2026-10-07T00:00:00Z',dryRun:false,outcome:'alarm',movement:[],counts:{open:5,queued:1,active:2,awaitingReview:1,blocked:0,merged:3,live:2,wipCap:4,wipFree:1},alarms:[{code:'sync-failed',detail:'x'},{code:'pr-closed',detail:'y',issue:42}],launched:[{id:'T1.2',issue:12,worker:'a',mode:'isolated',tier:'default',attempt:1,branch:'feat/t1-2'}],reaped:[],escalations:[],parked:[],promoted:[],assigned:[],streak:3,latched:{reason:'r'}}"
# Posts the report through a stub tracker and prints what fn(body) returns.
posted() { node -e "
const r=require('$SRC'); const base=$BASE; const bodies=[];
const tracker={ listComments:()=>({ok:true,comments:[]}), comment:(repo,n,body)=>{bodies.push(body); return {ok:true,url:'u'};} };
const rep=$1;
const res=r.post(tracker,{repo:'acme/host',epic:1},rep);
if(!res.ok||bodies.length!==1) throw new Error('post failed: '+JSON.stringify(res));
const body=bodies[0];
const found=[...body.matchAll(/<!-- fleet-cycle-summary: (.*?) -->/gs)];
const fn=$2; console.log(fn(body,found,rep));"; }

# --- one summary comment, read back by JSON.parse -----------------------------
OUT=$(posted "base" "(b,f)=>f.length")
assert_eq "1" "$OUT" "the posted body carries exactly one summary comment"

OUT=$(posted "base" "(b,f)=>JSON.stringify(JSON.parse(f[0][1]))")
assert_eq '{"cycleId":"c1","at":"2026-10-07T00:00:00Z","outcome":"alarm","counts":{"open":5,"queued":1,"active":2,"awaitingReview":1,"blocked":0,"merged":3,"live":2,"wipCap":4,"wipFree":1},"streak":3,"latched":{"reason":"r"},"alarms":[{"code":"sync-failed","issue":null},{"code":"pr-closed","issue":42}],"launched":[{"id":"T1.2","issue":12,"worker":"a","mode":"isolated","tier":"default","attempt":1,"branch":"feat/t1-2"}]}' "$OUT" "JSON.parse reads back cycleId, at, outcome, counts, streak, latched, alarm codes with issues, and launched rows"

OUT=$(posted "base" "(b,f)=>JSON.parse(f[0][1]).alarms.some(a=>'detail' in a)")
assert_eq "false" "$OUT" "alarm detail text stays out of the summary"

OUT=$(posted "base" "(b,f,rep)=>b.startsWith(require('$SRC').render(rep)+'\n')")
assert_eq "true" "$OUT" "the posted body is render() output followed by the summary"

OUT=$(posted "{...base,latched:null,streak:0,outcome:'exhaustion',alarms:[]}" "(b,f)=>{const s=JSON.parse(f[0][1]); return [s.latched,s.streak,s.alarms.length,'truncated' in s].join(' ')}")
assert_eq " 0 0 false" "$OUT" "an unlatched report carries latched null and no truncated flag"

# A value holding "-->" must not close the HTML comment early.
OUT=$(posted "{...base,launched:[{...base.launched[0],branch:'feat/x-->y<z'}]}" "(b,f)=>f.length===1&&JSON.parse(f[0][1]).launched[0].branch")
assert_eq "feat/x-->y<z" "$OUT" "a '-->' inside a value does not break the comment, and parses back intact"

# --- 8 KB cap ------------------------------------------------------------------
BIG="{...base,launched:Array.from({length:500},(_,i)=>({id:'T9.'+i,issue:1000+i,worker:'w'+(i%4),mode:'isolated',tier:'default',attempt:1,branch:'feat/t9-'+i+'-a-reasonably-long-branch-name',standards:{checks:['test'],rules:3,applicable:2}}))}"
OUT=$(posted "$BIG" "(b,f)=>Buffer.byteLength(f[0][0])<=8192")
assert_eq "true" "$OUT" "a report with 500 launched rows keeps the summary comment within 8 KB"

OUT=$(posted "$BIG" "(b,f)=>{const s=JSON.parse(f[0][1]); return [s.truncated,'launched' in s,s.cycleId,s.alarms.length].join(' ')}")
assert_eq "true false c1 2" "$OUT" "past 8 KB the launched rows are dropped, truncated is true, and the rest is kept"

# --- render() is unchanged -------------------------------------------------------
OUT=$(node -e "const r=require('$SRC'); const base=$BASE; console.log(r.render(base).includes('fleet-cycle-summary'))")
assert_eq "false" "$OUT" "render() output carries no summary comment"

# --- the summary does not defeat the repost check --------------------------------
OUT=$(node -e "
const r=require('$SRC'); const base=$BASE; const comments=[];
const tracker={ listComments:()=>({ok:true,comments:comments.map(b=>({body:b}))}), comment:(repo,n,body)=>{comments.push(body); return {ok:true,url:'u'};} };
const a=r.post(tracker,{repo:'x',epic:1},base); const b=r.post(tracker,{repo:'x',epic:1},base);
console.log(comments.length, b.skipped)")
assert_eq "1 true" "$OUT" "a repost of the same cycle is still skipped"

finish
