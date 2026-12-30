import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import { FleetDot } from '../FleetGroup.jsx';
import { localTime, relativeTime } from '../../time.js';

// The Running block of the Now view (A0.4): which workers run, for how long,
// and what each fleet's last cycle did. Every value is passed in: this file
// makes no request and reads no clock.
//
//   fleets         the entries of GET /api/fleets, in the order they are listed
//   packages       { <fleet id>: the answer of GET /api/fleets/:id/packages }
//   sessions       { <fleet id>: the answer of GET /api/fleets/:id/sessions },
//                  null for a fleet whose sessions are not known here
//   configs        { <fleet id>: the answer of GET /api/fleets/:id/config };
//                  its `loaded` gives wipCap and sessionTimeoutMinutes. A null
//                  config leaves out the slots and the timeout.
//   lastCycles     { <fleet id>: the newest cycle record
//                  (GET /api/fleets/:id/cycles?limit=1) }; a null record leaves
//                  out the last cycle.
//   now            the time, in milliseconds
//   onOpenWorkers  called with the fleet's id when a session's line is pressed;
//                  the view opens the Workers view of that fleet. Without it a
//                  line is text.
// A read that failed is { error: <message> } in place of its answer, as in
// ui/src/attention.js and ui/src/status.js.
//
// First, one line per live session (alive, as ui/src/status.js counts a
// running worker), in the order of the fleets, the oldest start first: the
// fleet's dot and name, the package's id and title, the worker, the attempt,
// the time since the start against the session timeout, and the last activity
// of the package's row. A session past NEAR of its timeout is marked `near its
// timeout`, one past it `over its timeout`.
//
// Then one line per fleet: how many workers run (`no worker running` for
// none), `<n> launchable, <m> slot(s) free` when it has both, and the time
// since its last cycle with the cycle's outcome. A slot is free when the live
// sessions are under wipCap, the count the cycle launches by (src/cycle.js).
// A peer's line says its workers run on its own machine: a GitHub peer's
// sessions are not known here, so no count is given for it. Sessions that
// were not read, or are not known, are said so, never `no worker running`.

export const NEAR = 0.8;

const MINUTE = 60 * 1000;

const failed = v => Boolean(v) && typeof v === 'object' && typeof v.error === 'string';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// "12 min" under an hour, then "2 h" or "2 h 15 min". A start ahead of now, a
// skewed clock, is 0 min.
function ranFor(milliseconds) {
  const m = Math.max(0, Math.floor(milliseconds / MINUTE));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

// A positive number of a fleet's loaded config, or null: no config, a config
// that was not read, or no such number.
function setting(config, key) {
  if (!config || failed(config) || !config.loaded) return null;
  const v = config.loaded[key];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

// The rows of a packages answer, or null when it was not read.
function rowsOf(answer) {
  return answer && !failed(answer) && Array.isArray(answer.packages) ? answer.packages.filter(Boolean) : null;
}

// The live sessions of a sessions answer, oldest start first; null when the
// answer is null (not known here) or was not read.
function liveOf(answer) {
  if (!answer || failed(answer) || !Array.isArray(answer.sessions)) return null;
  const start = s => { const t = Date.parse(s.startedAt); return Number.isNaN(t) ? Infinity : t; };
  // Array.prototype.sort is stable: sessions of one start keep their order.
  return answer.sessions.filter(s => s && s.alive === true).sort((x, y) => (start(x) > start(y)) - (start(x) < start(y)));
}

// "A1 The list of orders": the id, then the title unless the title starts
// with the id, as a package's does. The id alone when the session's package
// has no row.
function packageText(session, row) {
  const id = session.id ?? (row ? row.id : null) ?? `issue ${session.issue}`;
  const title = row && typeof row.title === 'string' ? row.title.trim() : '';
  if (!title) return String(id);
  return title.startsWith(String(id)) ? title : `${id} ${title}`;
}

// What a session's line says. timeout is 'near', 'over' or null.
function sessionLine(fleet, session, row, timeoutMinutes, now) {
  const start = typeof session.startedAt === 'string' ? Date.parse(session.startedAt) : NaN;
  let time = 'start time unknown';
  let timeout = null;
  if (!Number.isNaN(start)) {
    const elapsed = now - start;
    time = ranFor(elapsed);
    if (timeoutMinutes !== null) {
      const limit = timeoutMinutes * MINUTE;
      time = `${time} of ${ranFor(limit)}`;
      if (elapsed > limit) timeout = 'over';
      else if (elapsed > NEAR * limit) timeout = 'near';
    }
  }
  const activity = row && row.lastActivity && typeof row.lastActivity.text === 'string' ? row.lastActivity : null;
  const activityAgo = activity ? relativeTime(activity.at, now) : null;
  const facts = [
    session.worker ? `worker ${session.worker}` : 'worker unknown',
    ...(Number.isInteger(session.attempt) ? [`attempt ${session.attempt}`] : []),
    time,
  ];
  const mark = timeout === null ? null : `${timeout} its timeout`;
  const pkg = packageText(session, row);
  const name = [
    `${fleet.id}: ${pkg}`,
    ...facts,
    ...(mark ? [mark] : []),
    ...(activity ? [`last activity: ${activity.text}${activityAgo === null ? '' : `, ${activityAgo}`}`] : []),
  ].join(', ');
  return { key: `${fleet.id} ${session.issue} ${session.attempt}`, fleet, id: session.id ?? (row ? row.id : null), pkg, facts, timeout, mark, activity, activityAgo, name };
}

// What a fleet's line says: its parts, each { text } or { cycle }.
function fleetLine(fleet, { live, sessions, rows, config, lastCycle, now }) {
  const parts = [];
  const ownMachine = 'its workers run on its own machine';
  if (live !== null) parts.push({ text: live.length ? `${plural(live.length, 'worker')} running` : 'no worker running' });
  else if (failed(sessions)) parts.push({ text: `workers not read: ${sessions.error}` });
  else if (!fleet.peer) parts.push({ text: 'workers not known' });
  if (fleet.peer) parts.push({ text: ownMachine });

  const cap = setting(config, 'wipCap');
  if (cap !== null && live !== null && rows !== null) {
    const launchable = rows.filter(r => r.launchable === true).length;
    const free = Math.max(0, cap - live.length);
    if (launchable > 0 && free > 0) parts.push({ text: `${launchable} launchable, ${plural(free, 'slot')} free` });
  }

  if (failed(lastCycle)) parts.push({ text: `last cycle not read: ${lastCycle.error}` });
  else if (lastCycle) {
    const ago = relativeTime(lastCycle.at, now);
    const outcome = lastCycle.outcome || 'no outcome';
    parts.push(ago === null
      ? { text: `last cycle at an unknown time: ${outcome}` }
      : { cycle: { at: lastCycle.at, ago, outcome }, text: `last cycle ${ago}: ${outcome}` });
  }
  return { fleet, parts, name: `${fleet.id}: ${parts.map(p => p.text).join(', ')}` };
}

const LIST = { listStyle: 'none', m: 0, p: 0 };
const LINE = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.25, width: '100%', py: 0.5, textAlign: 'left', justifyContent: 'flex-start' };
const SEP = ' · ';

function SessionLine({ line, onOpenWorkers }) {
  const linked = typeof onOpenWorkers === 'function';
  const body = (
    <>
      <FleetDot fleet={line.fleet} />
      <Typography component="span" variant="body2" sx={{ fontWeight: 600 }}>{line.fleet.id}</Typography>
      <Typography component="span" variant="body2">{line.pkg}</Typography>
      <Typography component="span" variant="body2" color="text.secondary">{line.facts.join(SEP)}</Typography>
      {line.mark && (
        <Typography component="span" variant="body2" color={line.timeout === 'over' ? 'error.main' : 'warning.main'} sx={{ fontWeight: 600 }}>{line.mark}</Typography>
      )}
      {line.activity && (
        <Typography component="span" variant="body2" color="text.secondary">
          {line.activity.text}
          {line.activityAgo !== null && (
            <>
              {SEP}
              <Box component="time" dateTime={line.activity.at} title={localTime(line.activity.at)}>{line.activityAgo}</Box>
            </>
          )}
        </Typography>
      )}
    </>
  );
  return (
    <Box
      component="li"
      data-fleet={line.fleet.id}
      data-package={line.id}
      data-timeout={line.timeout === null ? undefined : line.timeout}
      aria-label={linked ? undefined : line.name}
      sx={linked ? undefined : LINE}
    >
      {linked
        ? <ButtonBase aria-label={line.name} title={`Open the workers of ${line.fleet.id}`} onClick={() => onOpenWorkers(line.fleet.id)} sx={{ ...LINE, borderRadius: 1, '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' } }}>{body}</ButtonBase>
        : body}
    </Box>
  );
}

function FleetLine({ line }) {
  return (
    <Box component="li" data-fleet={line.fleet.id} aria-label={line.name} sx={LINE}>
      <FleetDot fleet={line.fleet} />
      <Typography component="span" variant="body2" sx={{ fontWeight: 600 }}>{line.fleet.id}</Typography>
      <Typography component="span" variant="body2" color="text.secondary">
        {line.parts.map((p, n) => (
          <Box component="span" key={n}>
            {n > 0 && SEP}
            {p.cycle
              ? <>{'last cycle '}<Box component="time" dateTime={p.cycle.at} title={localTime(p.cycle.at)}>{p.cycle.ago}</Box>{`: ${p.cycle.outcome}`}</>
              : p.text}
          </Box>
        ))}
      </Typography>
    </Box>
  );
}

export default function Running({ fleets, packages, sessions, configs, lastCycles, now, onOpenWorkers }) {
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new TypeError(`Running: now must be a time in milliseconds, got ${JSON.stringify(now)}`);
  if (!Array.isArray(fleets)) throw new TypeError('Running: fleets must be the entries of GET /api/fleets');
  if (!fleets.length) return null;
  const of = (map, id) => (map && Object.prototype.hasOwnProperty.call(map, id) ? map[id] : null);

  const sessionLines = [];
  const fleetLines = [];
  for (const fleet of fleets) {
    const answer = of(sessions, fleet.id);
    const config = of(configs, fleet.id);
    const rows = rowsOf(of(packages, fleet.id));
    const live = liveOf(answer);
    const timeout = setting(config, 'sessionTimeoutMinutes');
    for (const s of live || []) {
      const row = rows === null ? null : rows.find(r => r.issue === s.issue) || null;
      sessionLines.push(sessionLine(fleet, s, row, timeout, now));
    }
    fleetLines.push(fleetLine(fleet, { live, sessions: answer, rows, config, lastCycle: of(lastCycles, fleet.id), now }));
  }

  return (
    <Box>
      {sessionLines.length > 0 && (
        <Box component="ul" aria-label="running workers" sx={{ ...LIST, mb: 1 }}>
          {sessionLines.map(l => <SessionLine key={l.key} line={l} onOpenWorkers={onOpenWorkers} />)}
        </Box>
      )}
      <Box component="ul" aria-label="fleets" sx={LIST}>
        {fleetLines.map(l => <FleetLine key={l.fleet.id} line={l} />)}
      </Box>
    </Box>
  );
}
