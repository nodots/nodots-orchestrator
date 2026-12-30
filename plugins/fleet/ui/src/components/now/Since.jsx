import { useCallback, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { FleetDot } from '../FleetGroup.jsx';
import { localTime, relativeTime } from '../../time.js';

// The Since block of the Now view (A0.4): what changed since the operator
// last pressed Mark as seen. The events are those of GET /api/activity (A0.3,
// src/ui/routes/activity.js); they are passed in, and this file makes no
// request.
//
// The window. Its start is the last time the operator pressed Mark as seen,
// kept in localStorage under SEEN_KEY as an ISO 8601 time. With none kept, a
// kept value that is not a time or is ahead of now, or storage that is not
// available, it is 24 hours before now, which is also what GET /api/activity
// takes when it is given no since. Opening the page does not move it: only
// the button does.
//
//   seenWindow(now)  -> { since, marked }: the start in milliseconds, and
//                       whether it is a kept mark
//   useSeen()        -> { since, marked, kept, markSeen }: the window as it
//                       was when the page opened, and markSeen(), which moves
//                       it to the present and keeps it. kept is false when the
//                       browser refused to keep it: the window still moves on
//                       this page, and a reload shows the last 24 hours.
// The view reads the events since `since` and gives them to the block.
//
// <Since>:
//   events      the events of the answer, each { at, fleet, kind, issue,
//               package, text, ref }
//   reads       the answer's `fleets`, [{ id, count, error }], or none. A fleet
//               with an error was not read: it is said, and `Nothing changed`
//               is then only of the fleets that were.
//   fleets      the entries of GET /api/fleets, for each event's dot
//   packages    { <fleet id>: the answer of GET /api/fleets/:id/packages }, for
//               the tracker URL of an event's issue
//   since       the start of the window, in milliseconds
//   marked      whether the start is a kept mark; when not, the line says it is
//               the last 24 hours
//   kept        false when the last mark was not kept
//   now         the time, in milliseconds
//   onMarkSeen  called when Mark as seen is pressed
//
// First the events counted by kind (`4 merged · 3 launched · 1 failed since
// <time>`), or `Nothing changed since <time>`. Then the events, newest first,
// SHOWN of them and the rest behind a button. An event's issue links to its
// row's tracker URL when that is http(s); any other URL is text, never a link.

export const SEEN_KEY = 'fleet-ui.now.seenAt';
export const SHOWN = 10;

const DAY = 24 * 60 * 60 * 1000;

// The kept mark in milliseconds, or null: none, not a time, or no storage. A
// browser that denies storage throws on the property or on the call.
function readSeen() {
  let kept;
  try { kept = window.localStorage.getItem(SEEN_KEY); } catch { return null; }
  const at = typeof kept === 'string' && kept !== '' ? Date.parse(kept) : NaN;
  return Number.isNaN(at) ? null : at;
}

// Keeps a mark; whether the browser kept it.
function keepSeen(at) {
  try { window.localStorage.setItem(SEEN_KEY, new Date(at).toISOString()); } catch { return false; }
  return true;
}

export function seenWindow(now = Date.now()) {
  const at = readSeen();
  // A mark ahead of now is a clock that was set back: it would hide every event.
  if (at === null || at > now) return { since: now - DAY, marked: false };
  return { since: at, marked: true };
}

export function useSeen() {
  const [seen, setSeen] = useState(() => ({ ...seenWindow(Date.now()), kept: true }));
  const markSeen = useCallback(() => {
    const at = Date.now();
    setSeen({ since: at, marked: true, kept: keepSeen(at) });
  }, []);
  return { ...seen, markSeen };
}

// The kinds of A0.3 in the order they are counted, each with its words.
const KINDS = [
  ['merged', () => 'merged'],
  ['launched', () => 'launched'],
  ['pr', n => (n === 1 ? 'PR opened' : 'PRs opened')],
  ['answered', () => 'answered'],
  ['failed', () => 'failed'],
  ['latched', () => 'latched'],
];

// "4 merged · 3 launched · 1 failed": the known kinds in their order, then any
// other kind by its name, in the order first met.
function counted(events) {
  const counts = new Map();
  for (const e of events) counts.set(e.kind, (counts.get(e.kind) || 0) + 1);
  const parts = [];
  for (const [kind, words] of KINDS) {
    if (!counts.has(kind)) continue;
    parts.push(`${counts.get(kind)} ${words(counts.get(kind))}`);
    counts.delete(kind);
  }
  for (const [kind, n] of counts) parts.push(`${n} ${kind}`);
  return parts.join(' · ');
}

// The tracker URL of an event's issue: its row's, when the rows were read and
// the URL is http(s). A tracker URL is untrusted, so anything else is null.
function trackerUrl(packages, event) {
  const answer = packages ? packages[event.fleet] : null;
  const rows = answer && Array.isArray(answer.packages) ? answer.packages : [];
  const row = rows.find(r => r && r.issue === event.issue);
  return row && typeof row.url === 'string' && /^https?:\/\//i.test(row.url) ? row.url : null;
}

function EventLine({ event, fleet, url, now }) {
  const ago = relativeTime(event.at, now);
  const text = String(event.text);
  const hasIssue = event.issue !== null && event.issue !== undefined;
  return (
    <Box
      component="li"
      data-kind={event.kind}
      aria-label={`${event.fleet}: ${text}${ago === null ? '' : `, ${ago}`}`}
      sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.25, py: 0.5 }}
    >
      <FleetDot fleet={fleet} />
      <Typography component="span" variant="body2" sx={{ fontWeight: 600 }}>{event.fleet}</Typography>
      <Typography component="span" variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{text}</Typography>
      {hasIssue && (url !== null
        ? <Link variant="body2" href={url} target="_blank" rel="noreferrer">{`issue ${event.issue}`}</Link>
        : <Typography component="span" variant="body2" color="text.secondary">{`issue ${event.issue}`}</Typography>)}
      {ago !== null && (
        <Typography component="time" variant="body2" color="text.secondary" dateTime={event.at} title={localTime(event.at)}>{ago}</Typography>
      )}
    </Box>
  );
}

export default function Since({ events, reads, fleets, packages, since, marked = true, kept = true, now, onMarkSeen }) {
  const [all, setAll] = useState(false);
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new TypeError(`Since: now must be a time in milliseconds, got ${JSON.stringify(now)}`);
  if (typeof since !== 'number' || !Number.isFinite(since)) throw new TypeError(`Since: since must be a time in milliseconds, got ${JSON.stringify(since)}`);
  if (!Array.isArray(events)) throw new TypeError('Since: events must be the events of GET /api/activity');

  // Newest first; an event whose time does not parse is last. The sort is
  // stable, so events of one time keep the order the answer gave them.
  const time = e => { const t = Date.parse(e.at); return Number.isNaN(t) ? -Infinity : t; };
  const ordered = events.filter(Boolean).sort((x, y) => (time(y) > time(x)) - (time(y) < time(x)));
  const shown = all ? ordered : ordered.slice(0, SHOWN);
  const unread = (Array.isArray(reads) ? reads : []).filter(r => r && typeof r.error === 'string');
  const from = `since ${localTime(since)}${marked ? '' : ' (the last 24 hours)'}`;
  const summary = ordered.length
    ? `${counted(ordered)} ${from}`
    : `Nothing changed ${from}${unread.length ? ' in the fleets that were read' : ''}`;
  const fleetOf = id => (Array.isArray(fleets) ? fleets.find(f => f && f.id === id) : null) || null;

  return (
    <Box>
      <Stack direction="row" alignItems="center" sx={{ flexWrap: 'wrap', columnGap: 2, rowGap: 0.5 }}>
        <Typography variant="body2" data-testid="since-summary">{summary}</Typography>
        <Button size="small" variant="outlined" onClick={() => onMarkSeen()} disabled={typeof onMarkSeen !== 'function'}>Mark as seen</Button>
      </Stack>
      {!kept && (
        <Typography variant="caption" color="text.secondary" component="p">This browser did not keep the mark: a reload shows the last 24 hours.</Typography>
      )}
      {unread.map(r => <Alert key={r.id} severity="error" sx={{ mt: 1 }}>{`${r.id}: not read: ${r.error}`}</Alert>)}
      {shown.length > 0 && (
        <Box component="ul" aria-label="events" sx={{ listStyle: 'none', m: 0, mt: 1, p: 0 }}>
          {shown.map((e, n) => <EventLine key={n} event={e} fleet={fleetOf(e.fleet)} url={trackerUrl(packages, e)} now={now} />)}
        </Box>
      )}
      {ordered.length > shown.length && (
        <Button size="small" onClick={() => setAll(true)}>{`Show ${ordered.length - shown.length} more`}</Button>
      )}
    </Box>
  );
}
