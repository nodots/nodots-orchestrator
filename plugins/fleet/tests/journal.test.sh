#!/usr/bin/env bash
# Fixture test for src/journal.js: the append-only record of what happened to
# each exception. Appends and reads, the read filters, a torn last line, 50
# appends from 5 processes at once, the refusals, and the file mode.
set -uo pipefail
cd "$(dirname "$0")"
. ./lib.sh

SRC="$(cd .. && pwd -P)/src/journal.js"
assert_file "$SRC" "journal.js exists"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
TMP=$(cd "$TMP" && pwd -P)

# js <state dir name> <script> — run a script with the module as j and the
# state directory as d.
js() { node -e "const j=require('$SRC'); const d='$TMP/$1'; $2"; }
# lines <state dir name> — the number of newline-ended lines in the journal.
lines() { node -e "const t=require('fs').readFileSync('$TMP/$1/events.jsonl','utf8'); console.log(t.split('\n').length-1)"; }

# --- no file -----------------------------------------------------------------
OUT=$(js none "console.log(JSON.stringify(j.read(d)))")
assert_eq '{"events":[],"skipped":0}' "$OUT" "read with no file returns no events and skipped 0"
[ -e "$TMP/none" ] && _fail "read makes no directory" "$TMP/none exists" || _pass "read makes no directory"

# --- the types ---------------------------------------------------------------
OUT=$(js none "console.log(j.TYPES.join(','))")
assert_eq "raised,cleared,answered,applied,failed,acknowledged" "$OUT" "TYPES lists the six event types"

# --- two appends, then read --------------------------------------------------
OUT=$(js a "
const w=j.append(d,{type:'raised',key:'ask:Q1',issue:7,package:'J0.1',detail:'which option'});
const x=j.append(d,{type:'answered',key:'ask:Q1',issue:7,by:'coordinator kr',option:'b',label:'Wait',note:'after the merge',cycleId:'c-2'});
const r=j.read(d);
const iso=/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;
console.log(r.events.length, r.skipped, r.events.map(e=>e.type).join(','), r.events.every(e=>iso.test(e.at)));
console.log(JSON.stringify(w)===JSON.stringify(r.events[0]), JSON.stringify(x)===JSON.stringify(r.events[1]));
console.log(Object.keys(r.events[0]).join(','));
console.log(Object.keys(r.events[1]).join(','));")
assert_eq $'2 0 raised,answered true\ntrue true\nat,type,key,issue,package,detail\nat,type,key,issue,by,option,label,note,cycleId' "$OUT" \
  "two appends read back in order with at set; append returns the event written; only set fields are written"
assert_eq "2" "$(lines a)" "each append is one line"

# The directory is made when absent, nested or not.
OUT=$(js deep/er/state "j.append(d,{type:'raised',key:'latched'}); console.log(j.read(d).events.length)")
assert_eq "1" "$OUT" "append makes the state directory when absent"

# An at the caller sets is kept; null and undefined fields are not written.
OUT=$(js at "
const w=j.append(d,{type:'cleared',key:'alarm:no-progress#9',at:'2026-01-02T03:04:05.000Z',issue:null,note:undefined});
console.log(JSON.stringify(w)); console.log(require('fs').readFileSync(d+'/events.jsonl','utf8')===JSON.stringify(w)+'\n')")
assert_eq $'{"at":"2026-01-02T03:04:05.000Z","type":"cleared","key":"alarm:no-progress#9"}\ntrue' "$OUT" \
  "an at the caller sets is kept, and unset fields are left out of the line"

# --- file mode ---------------------------------------------------------------
# node, not stat: `stat -f` means "filesystem" on GNU and "format" on BSD.
perm=$(node -e "console.log((require('fs').statSync('$TMP/a/events.jsonl').mode & 0o777).toString(8))")
assert_eq "600" "$perm" "events.jsonl is 0600"
chmod 644 "$TMP/a/events.jsonl"
js a "j.append(d,{type:'applied',key:'ask:Q1',issue:7})"
perm=$(node -e "console.log((require('fs').statSync('$TMP/a/events.jsonl').mode & 0o777).toString(8))")
assert_eq "600" "$perm" "a journal found with a wider mode is set back to 0600"

# --- filters -----------------------------------------------------------------
js f "
j.append(d,{at:'2026-03-01T00:00:00.000Z',type:'raised',key:'ask:Q1',issue:7});
j.append(d,{at:'2026-03-02T00:00:00.000Z',type:'raised',key:'held:8',issue:8});
j.append(d,{at:'2026-03-03T00:00:00.000Z',type:'answered',key:'ask:Q1',issue:7,option:'a'});
j.append(d,{at:'2026-03-04T00:00:00.000Z',type:'cleared',key:'held:8',issue:8});
j.append(d,{at:'2026-03-05T00:00:00.000Z',type:'raised',key:'latched'});"
show="r=>r.events.map(e=>e.at.slice(8,10)+e.type[0]).join(' ')+' /'+r.skipped"
OUT=$(js f "console.log(($show)(j.read(d)))")
assert_eq "01r 02r 03a 04c 05r /0" "$OUT" "read with no filter returns every event, oldest first"
OUT=$(js f "console.log(($show)(j.read(d,{since:'2026-03-03T00:00:00.000Z'})))")
assert_eq "03a 04c 05r /0" "$OUT" "since keeps the events at or after it"
OUT=$(js f "console.log(($show)(j.read(d,{since:new Date('2026-03-04T12:00:00Z')})))")
assert_eq "05r /0" "$OUT" "since takes a Date"
OUT=$(js f "console.log(($show)(j.read(d,{key:'ask:Q1'})))")
assert_eq "01r 03a /0" "$OUT" "key keeps the events of that key"
OUT=$(js f "console.log(($show)(j.read(d,{issue:8})))")
assert_eq "02r 04c /0" "$OUT" "issue keeps the events of that issue"
OUT=$(js f "console.log(($show)(j.read(d,{limit:2})))")
assert_eq "04c 05r /0" "$OUT" "limit keeps the newest n, oldest first"
OUT=$(js f "console.log(($show)(j.read(d,{limit:99})))")
assert_eq "01r 02r 03a 04c 05r /0" "$OUT" "a limit over the count keeps every event"
OUT=$(js f "console.log(($show)(j.read(d,{limit:0})))")
assert_eq " /0" "$OUT" "limit 0 keeps none"
OUT=$(js f "console.log(($show)(j.read(d,{since:'2026-03-02T00:00:00.000Z',issue:8,limit:1})))")
assert_eq "04c /0" "$OUT" "the filters combine, and limit applies last"
OUT=$(js f "console.log(($show)(j.read(d,{key:'ask:none'})))")
assert_eq " /0" "$OUT" "a key with no event returns none"
OUT=$(js f "for (const o of [{since:'yesterday'},{limit:-1},{limit:1.5},{limit:'2'}]) { try { j.read(d,o); console.log('no throw') } catch (e) { console.log(e.code) } }")
assert_eq $'EUSAGE\nEUSAGE\nEUSAGE\nEUSAGE' "$OUT" "a since that is no date and a limit that is no count are refused"

# --- a torn last line --------------------------------------------------------
js t "j.append(d,{type:'raised',key:'ask:Q1'}); j.append(d,{type:'answered',key:'ask:Q1',option:'a'});"
printf '{"at":"2026-03-01T00:00:00.000Z","type":"clea' >> "$TMP/t/events.jsonl"
OUT=$(js t "const r=j.read(d); console.log(r.events.map(e=>e.type).join(','), r.skipped)")
assert_eq "raised,answered 1" "$OUT" "a last line cut mid-object is skipped and counted, and the whole lines are read"
js t "j.append(d,{type:'applied',key:'ask:Q1'})"
OUT=$(js t "const r=j.read(d); console.log(r.events.map(e=>e.type).join(','), r.skipped)")
assert_eq "raised,answered,applied 1" "$OUT" "an append after a torn line lands on its own line"
OUT=$(node -e "const l=require('fs').readFileSync('$TMP/t/events.jsonl','utf8').split('\n'); console.log(l.length, l[2].endsWith('\"clea'), JSON.parse(l[3]).type, l[4]==='')")
assert_eq "5 true applied true" "$OUT" "the torn line is left as it was, and the new line follows it"
# Lines that are JSON but no event object, and a blank line, do not throw.
printf '\n7\n[1]\nnull\n' >> "$TMP/t/events.jsonl"
OUT=$(js t "const r=j.read(d); console.log(r.events.length, r.skipped)")
assert_eq "3 4" "$OUT" "a line that is JSON but no object is skipped and counted; a blank line is not counted"

# --- 50 appends from 5 processes at once -------------------------------------
mkdir -p "$TMP/c"
pids=()
for p in 1 2 3 4 5; do
  node -e "const j=require('$SRC'); const until=$(( $(date +%s) + 1 ))*1000; while (Date.now()<until); for (let i=0;i<10;i++) j.append('$TMP/c',{type:'raised',key:'ask:P$p-'+i,issue:$p,note:'x'.repeat(4000)});" &
  pids+=($!)
done
failed=0
for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
assert_eq "0" "$failed" "five concurrent writers all exit 0"
# Blank lines are not counted: a writer that sees another's line half written
# starts its own with a newline, which leaves a blank line that read ignores.
OUT=$(node -e "console.log(require('fs').readFileSync('$TMP/c/events.jsonl','utf8').split('\n').filter(Boolean).length)")
assert_eq "50" "$OUT" "50 concurrent appends leave 50 lines, blank ones aside"
OUT=$(node -e "const l=require('fs').readFileSync('$TMP/c/events.jsonl','utf8').split('\n').filter(Boolean); const k=new Set(l.map(x=>JSON.parse(x).key)); console.log(l.length, k.size)")
assert_eq "50 50" "$OUT" "every one of the 50 lines parses, and no event is lost or doubled"
OUT=$(js c "const r=j.read(d); console.log(r.events.length, r.skipped, [1,2,3,4,5].map(p=>r.events.filter(e=>e.issue===p).map(e=>e.key.split('-')[1]).join('')).join(' '))")
assert_eq "50 0 0123456789 0123456789 0123456789 0123456789 0123456789" "$OUT" "read returns all 50, each writer's events in its own order"

# --- refusals: each throws and leaves the file unchanged ---------------------
cp "$TMP/a/events.jsonl" "$TMP/a.before"
refuse() { # <label> <event expression>
  local out
  out=$(js a "try { j.append(d,$2); console.log('no throw') } catch (e) { console.log(e.code) }")
  assert_eq "EUSAGE" "$out" "$1 throws"
  cmp -s "$TMP/a/events.jsonl" "$TMP/a.before" && _pass "$1 leaves the file unchanged" || _fail "$1 leaves the file unchanged" "events.jsonl differs"
}
refuse "an unknown type" "{type:'opened',key:'ask:Q1'}"
refuse "a missing type" "{key:'ask:Q1'}"
refuse "a missing key" "{type:'raised'}"
refuse "an empty key" "{type:'raised',key:''}"
refuse "a key that is no string" "{type:'raised',key:7}"
refuse "an oversize event" "{type:'raised',key:'ask:Q1',detail:'x'.repeat(9000)}"
refuse "an event oversize only in bytes" "{type:'raised',key:'ask:Q1',detail:'é'.repeat(4200)}"
refuse "a field outside the shape" "{type:'raised',key:'ask:Q1',color:'red'}"
refuse "an at that is no date" "{type:'raised',key:'ask:Q1',at:'yesterday'}"
refuse "no event" "null"

# The limit is 8192 bytes for the line: at it is written, one over is not.
OUT=$(js edge "
const base=Buffer.byteLength(JSON.stringify({at:'2026-01-01T00:00:00.000Z',type:'raised',key:'k',detail:''}));
const ev=n=>({at:'2026-01-01T00:00:00.000Z',type:'raised',key:'k',detail:'x'.repeat(n)});
j.append(d,ev(j.MAX_LINE_BYTES-base));
try { j.append(d,ev(j.MAX_LINE_BYTES-base+1)); console.log('no throw') } catch (e) { console.log(e.code) }
const t=require('fs').readFileSync(d+'/events.jsonl','utf8'); console.log(j.MAX_LINE_BYTES, Buffer.byteLength(t.split('\n')[0]), t.split('\n').length-1)")
assert_eq $'EUSAGE\n8192 8192 1' "$OUT" "a line of 8192 bytes is written; 8193 is refused"

# A refusal with no journal yet makes neither the file nor the directory.
js fresh "try { j.append(d,{type:'nope',key:'k'}) } catch (e) {}"
[ -e "$TMP/fresh" ] && _fail "a refused append makes nothing" "$TMP/fresh exists" || _pass "a refused append makes nothing"

finish
