import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { get, getUnblock, send } from '../api.js';
import { COLUMNS, columnOf, faultOf, isBlocked, isLaunchAlarm, placeOf } from '../columns.js';
import { FleetDot, useFleetStripe } from '../components/FleetGroup.jsx';
import UnblockWizard from '../components/unblock/UnblockWizard.jsx';
import { localTime, relativeTime } from '../time.js';
import { useUrlParams } from '../urlState.js';
import { TrustFixLink } from './Trust.jsx';

// The Board: one column per place (columns.js), one card per package. A package
// with no cell: label is in Backlog, the first column. One that needs the
// operator is in Blocked, the second: cell:blocked, a fault (faultOf) or an
// open launch alarm, its card carrying a warning chip naming why, then the
// decision it waits on and a link to where that is made (G0.8). A closed
// issue is not shown, unless it merged: then it is under Merged, collapsed. An
// open issue that is not a package is under Not a package, collapsed. Packages
// come from the shell (GET /api/fleets/:id/packages); tier and attempt come
// from the newest dispatch in GET /api/fleets/:id/sessions.
//
// G0.10: a column is no taller than the window leaves it; past that its cards
// scroll under its header (useColumnMaxHeight). Its cards are oldest activity
// first (oldestFirst). A switch above the columns, Compact cards, makes every
// card compact: cards=compact in the URL fragment. It is a switch, not a
// button group: the shell's tiles are the page's only role="group" elements
// (test/header-buttons.test.jsx).

// The order of the cards in a column (G0.10): oldest lastActivity.at first,
// so the package left longest is on top; then the packages with no activity,
// or one whose time does not parse, by issue number. Equal times are by issue
// number too. items are { fleet, p }; a new list is returned.
const activityTime = p => {
  const t = p.lastActivity ? Date.parse(p.lastActivity.at) : NaN;
  return Number.isNaN(t) ? null : t;
};
export function oldestFirst(items) {
  return items
    .map(item => ({ item, t: activityTime(item.p) }))
    .sort((a, b) => {
      if (a.t !== b.t) {
        if (a.t === null) return 1;
        if (b.t === null) return -1;
        return a.t - b.t;
      }
      return a.item.p.issue - b.item.p.issue;
    })
    .map(e => e.item);
}

// The id of the Merged section, which the Merged tile scrolls to.
export const MERGED_SECTION_ID = 'board-merged';

// Why a package in Blocked is there, beyond its cell:blocked label, or null:
// its fault, else its first open launch alarm.
export function blockedWhy(p) {
  const fault = faultOf(p);
  if (fault) return fault;
  const alarm = (Array.isArray(p.alarms) ? p.alarms : []).find(isLaunchAlarm);
  return alarm ? `alarm ${alarm.code}` : null;
}

export const NO_REASON = 'blocked: no recorded reason';

// The decision a package in Blocked waits on (G0.8), first match:
//   ask    a parked BLOCKER.md ask among the fleet's unblock items for its
//          issue. text is its question; item is where the wizard opens.
//   trust  an open launch-trust alarm; text is its detail. It comes before
//          the alarm's own unblock item (J0.11): trust is fixed on the Trust
//          page, not decided in the wizard.
//   ask    an alarm item of the unblock list for its issue (all a drop
//          fleet's holds); text is its question.
//   alarm  another open launch alarm (launch-*, unlaunchable); its detail.
//   issue  a fault (faultOf): its SCOPE.json, its label, or its PR's.
//   none   nothing recorded: NO_REASON.
// unblock is the fleet's unblock read ({ status, data }); while it is loading,
// or when it failed, the alarm and fault texts stand.
export function blockedDecision(p, unblock) {
  const items = unblock && unblock.status === 'ok' && Array.isArray(unblock.data.items) ? unblock.data.items : [];
  const mine = items.filter(i => i.issue === p.issue);
  const asked = mine.find(i => i.source === 'blocker');
  if (asked) return { kind: 'ask', text: asked.question || `ask ${asked.decisionId}: question not parsed`, item: asked };
  const alarms = Array.isArray(p.alarms) ? p.alarms : [];
  const detailOf = a => (a.detail === undefined || a.detail === null || a.detail === '' ? `alarm ${a.code}` : String(a.detail));
  const trust = alarms.find(a => isLaunchAlarm(a) && a.code === 'launch-trust');
  if (trust) return { kind: 'trust', text: detailOf(trust), alarm: trust };
  const item = mine.find(i => i.source === 'alarm');
  if (item) return { kind: 'ask', text: item.question || `alarm ${item.alarm.code}`, item };
  const alarm = alarms.find(isLaunchAlarm);
  if (alarm) return { kind: 'alarm', text: detailOf(alarm), alarm };
  const fault = faultOf(p);
  if (fault) return { kind: 'issue', text: fault };
  return { kind: 'none', text: NO_REASON };
}

// What a package waits on, from the read model's own fields.
export function waitsOn(p) {
  const out = [];
  for (const problem of p.problems || []) out.push(`SCOPE.json: ${problem}`);
  for (const d of p.deps || []) if (!d.merged) out.push(d.id || d.branch);
  if (p.status === 'cell:queued' && !p.worker) out.push('a worker: label');
  if (columnOf(p.status) === 'review') out.push('review');
  return out;
}

// What one launch run did, from the route's answer (routes/launch.js): the
// package is dispatched only when `fleet launch` exited 0 and launched it.
export function launchOutcome(r, issue) {
  const report = (r && r.report) || {};
  const launched = Array.isArray(report.launched) && report.launched.some(l => l.issue === issue);
  if (r && r.exit === 0 && launched) return { ok: true, text: `dispatched in cycle ${r.cycleId}` };
  const alarms = (Array.isArray(report.alarms) ? report.alarms : []).map(a => `${a.code}: ${a.detail}`);
  // stdout is the JSON report, read above; only stderr is shown as text.
  const why = alarms.length ? alarms.join('; ') : (r && (r.stderrTail || '').trim()) || 'nothing launched';
  const exit = r && r.timedOut ? 'timed out' : `exit ${r ? r.exit : 'unknown'}`;
  return { ok: false, text: `not dispatched (${exit}): ${why}` };
}

// Dispatch for a package the read model marks launchable: POST
// /api/fleets/:id/actions/launch { issue }, which runs `fleet launch <issue>
// --apply`. Rendered for launchable packages only. Once a launch succeeds the
// button is disabled while it stays mounted; the packages are not read again,
// so a remounted button is enabled, and the server refuses a second launch
// (409: the package has a session).
export function DispatchButton({ fleet, p }) {
  const [state, setState] = useState({ status: 'idle' });
  if (!p.launchable) return null;
  const dispatch = () => {
    setState({ status: 'running' });
    send('POST', `/api/fleets/${encodeURIComponent(fleet.id)}/actions/launch`, { issue: p.issue }).then(
      r => setState({ status: 'done', ...launchOutcome(r, p.issue) }),
      e => setState({ status: 'done', ok: false, text: e.message }),
    );
  };
  const disabled = state.status === 'running' || (state.status === 'done' && state.ok);
  return (
    <Box sx={{ mt: 1 }}>
      <Button size="small" variant="contained" aria-label={`Dispatch ${p.id}`} disabled={disabled} onClick={dispatch}>
        {state.status === 'running' ? 'Dispatching…' : 'Dispatch'}
      </Button>
      {state.status === 'done' && (
        <Typography variant="body2" role="status" color={state.ok ? 'success.main' : 'error.main'} sx={{ mt: 0.5 }}>{state.text}</Typography>
      )}
    </Box>
  );
}

// The newest dispatch of a package the sessions read knows, or null: none, or
// a read that is loading, failed, or on a peer's machine.
function lastDispatch(dispatchState, id) {
  const list = dispatchState.status === 'ok' ? dispatchState.dispatches[id] : null;
  return Array.isArray(list) && list.length > 0 ? list[list.length - 1] : null;
}

function attemptText(dispatchState, id) {
  if (dispatchState.status === 'loading') return 'attempt loading';
  if (dispatchState.status === 'error') return 'attempt unknown';
  if (dispatchState.status === 'peer') return 'attempt on the peer\'s machine';
  const last = lastDispatch(dispatchState, id);
  return last ? `attempt ${last.n} · tier ${last.tier}` : 'not dispatched';
}

// The worker line (G0.9), or null when there is nothing to say: no worker and
// no dispatch. A package with a worker shows it and its attempt; one dispatched
// and since left with no worker shows the attempt alone.
function runText(p, dispatchState) {
  if (p.worker) return `worker ${p.worker} · ${attemptText(dispatchState, p.id)}`;
  return lastDispatch(dispatchState, p.id) ? attemptText(dispatchState, p.id) : null;
}

const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' };

function prText(pr) {
  return `${pr.repo}#${pr.number}${pr.isDraft ? ' (draft)' : ''}`;
}

function stampText(stamp) {
  return stamp ? `stamp ${stamp.suite} @ ${String(stamp.sha).slice(0, 7)} (${stamp.current ? 'current' : 'stale'})` : 'no stamp';
}

// PullRequest and Stamp are spans: they share one card line, shown only for a
// package with a PR (G0.9). When the line is too narrow the PR is ellipsized
// first, so the stamp's state stays readable.
function PullRequest({ pr }) {
  // A tracker URL is untrusted: only http(s) becomes a link.
  if (typeof pr.url === 'string' && /^https?:\/\//i.test(pr.url)) {
    return <Link variant="body2" href={pr.url} target="_blank" rel="noreferrer">{prText(pr)}</Link>;
  }
  return <Typography variant="body2" component="span">{prText(pr)}</Typography>;
}

function Stamp({ stamp }) {
  return (
    <Typography variant="body2" component="span" color={!stamp ? 'text.secondary' : stamp.current ? 'success.main' : 'warning.main'}>
      {stampText(stamp)}
    </Typography>
  );
}

// A clock for relative times: the time now, read again each minute. One
// interval for the Board, whatever the number of cards.
const CLOCK_MS = 60 * 1000;
function useClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

// The last thing that happened on a package (row.lastActivity, G0.1), on one
// line: its text, then how long ago ("3 h ago") in a <time> whose title is the
// date and time in the browser's locale and time zone. The text is ellipsized
// first, so the time stays readable; the line's title carries both. A time
// that does not parse is not shown: the text stands alone.
function LastActivity({ activity, now }) {
  const relative = relativeTime(activity.at, now);
  const local = relative === null ? null : localTime(activity.at);
  const text = String(activity.text);
  return (
    <Typography
      data-line="activity"
      variant="body2"
      component="div"
      color="text.secondary"
      title={local === null ? text : `${text} · ${local}`}
      sx={{ display: 'flex', whiteSpace: 'pre' }}
    >
      <Box component="span" sx={ELLIPSIS}>{text}</Box>
      {local !== null && (
        <>
          <Box component="span" sx={{ flexShrink: 0 }}>{' · '}</Box>
          <Box component="time" dateTime={activity.at} title={local} sx={{ flexShrink: 0 }}>{relative}</Box>
        </>
      )}
    </Typography>
  );
}

// One line, ellipsized; the details toggle lists every entry, one per line.
function WaitsOn({ waits }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <Box>
      <Box data-line="waits" sx={{ display: 'flex', alignItems: 'baseline', gap: 0.5 }}>
        <Typography variant="body2" color="text.secondary" noWrap sx={{ flex: 1, minWidth: 0 }} title={`waits on ${waits.join(', ')}`}>
          {`waits on ${waits.join(', ')}`}
        </Typography>
        <Button
          size="small"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(v => !v)}
          sx={{ p: 0, minWidth: 0, flexShrink: 0, lineHeight: 1.43, textTransform: 'none' }}
        >
          details
        </Button>
      </Box>
      {open && (
        <Box component="ul" id={listId} sx={{ m: 0, pl: 2 }}>
          {waits.map((w, i) => (
            <Typography key={i} component="li" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{w}</Typography>
          ))}
        </Box>
      )}
    </Box>
  );
}

// A link to a fleet's Alarms view: an anchor, so it opens in a new tab too; a
// plain click is a view change like the nav's, one history entry.
function AlarmsLink({ fleetId, children, ...props }) {
  const [params, setParams] = useUrlParams();
  const to = { view: 'alarms', fleet: fleetId };
  const open = e => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setParams(to, { push: true });
  };
  return <Link href={`#${new URLSearchParams({ ...params, ...to }).toString()}`} onClick={open} {...props}>{children}</Link>;
}

// Where a decision is made, by its kind (blockedDecision), or null:
//   ask    the unblock wizard, opened at the item (a guide for a peer);
//   trust  the fleet's Trust page; a peer's trust is accepted on its own
//          machine, so its link is its Alarms view;
//   alarm  the fleet's Alarms view;
//   issue  the issue on the tracker, the row's url (src/ui/model.js); a drop
//          fleet's older snapshot has none, and then there is no link. A
//          tracker URL is untrusted: only http(s) becomes a link.
function FixLink({ fleet, p, decision, onDecide }) {
  const sx = { flexShrink: 0 };
  if (decision.kind === 'ask') {
    return (
      <Link component="button" type="button" variant="body2" aria-label={`Decide ${decision.item.decisionId}`} onClick={() => onDecide(fleet, decision.item)} sx={sx}>
        Decide
      </Link>
    );
  }
  if (decision.kind === 'trust' && !fleet.peer) {
    return <TrustFixLink fleetId={fleet.id} variant="body2" aria-label={`Fix ${p.id}: accept workspace trust`} sx={sx}>Fix</TrustFixLink>;
  }
  if (decision.kind === 'trust' || decision.kind === 'alarm') {
    return <AlarmsLink fleetId={fleet.id} variant="body2" aria-label={`Open alarm ${decision.alarm.code} for ${p.id}`} sx={sx}>Alarms</AlarmsLink>;
  }
  if (decision.kind === 'issue' && typeof p.url === 'string' && /^https?:\/\//i.test(p.url)) {
    return <Link variant="body2" href={p.url} target="_blank" rel="noreferrer" aria-label={`Open issue #${p.issue}`} sx={sx}>Issue</Link>;
  }
  return null;
}

// The decision a Blocked card waits on, clamped to two lines (the whole text
// is its title), and the link to where it is made.
function Decision({ fleet, p, unblock, onDecide }) {
  const decision = blockedDecision(p, unblock);
  return (
    <Box data-line="decision" data-kind={decision.kind} sx={{ display: 'flex', alignItems: 'baseline', gap: 0.5 }}>
      <Typography
        data-decision
        variant="body2"
        title={decision.text}
        sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
      >
        {decision.text}
      </Typography>
      <FixLink fleet={fleet} p={p} decision={decision} onDecide={onDecide} />
    </Box>
  );
}

// A compact card (G0.9): the title, clamped to two lines; then, smaller, id,
// #issue and chips; worker · attempt · tier; PR · stamp; what it waits on; its
// last activity. A line with nothing to say is not there: no worker line with
// no worker and no dispatch, no PR line (the stamp goes with it) with no PR,
// no last activity when the row has none. In Blocked (showFault), the decision
// it waits on and its link come after the id line.
//
// compact (G0.10) leaves three lines: the title, the id line with its status
// chips, and the last activity. The decision, the worker, the PR, what it
// waits on and Dispatch are on the detailed card.
//
// G0.11: the card's left border is a stripe in its fleet's color; in All
// fleets (showFleet) the fleet chip has the color's dot beside the name.
function PackageCard({ fleet, p, dispatchState, showLabel, showFault, showFleet, unblock, onDecide, now, compact = false }) {
  const waits = compact ? [] : waitsOn(p);
  const fault = showFault ? blockedWhy(p) : null;
  const run = compact ? null : runText(p, dispatchState);
  const prLine = p.pr ? `${prText(p.pr)} · ${stampText(p.stamp)}` : null;
  const stripe = useFleetStripe(fleet);
  return (
    <Card component="article" aria-label={p.id} variant="outlined" style={stripe}>
      <CardContent sx={{ p: 1, '&:last-child': { pb: 1 } }}>
        <Typography
          data-line="title"
          variant="subtitle2"
          component="p"
          title={p.title}
          sx={{ lineHeight: 1.3, overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
        >
          {p.title}
        </Typography>
        <Stack data-line="head" direction="row" useFlexGap flexWrap="wrap" columnGap={0.75} rowGap={0.25} alignItems="center" sx={{ my: 0.25 }}>
          <Typography variant="caption" component="span" sx={{ fontWeight: 600 }}>{p.id}</Typography>
          <Typography variant="caption" component="span" color="text.secondary">{`#${p.issue}`}</Typography>
          {isBlocked(p.status) && <Chip size="small" color="error" label="blocked" />}
          {showLabel && <Chip size="small" variant="outlined" label={p.status || 'no cell: label'} />}
          {fault && <Chip size="small" color="warning" label={fault} sx={{ maxWidth: '100%' }} />}
          {showFleet && (
            <Chip
              size="small"
              variant="outlined"
              color="primary"
              label={(
                <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
                  <FleetDot fleet={fleet} size={8} />
                  {`fleet ${fleet.id}`}
                </Box>
              )}
            />
          )}
        </Stack>
        {showFault && !compact && <Decision fleet={fleet} p={p} unblock={unblock} onDecide={onDecide} />}
        {run !== null && <Typography data-line="run" variant="body2" noWrap title={run}>{run}</Typography>}
        {p.pr && !compact && (
          <Typography data-line="pr" variant="body2" component="div" title={prLine} sx={{ display: 'flex', whiteSpace: 'pre' }}>
            <Box component="span" sx={{ ...ELLIPSIS, flexShrink: 1000 }}><PullRequest pr={p.pr} /></Box>
            <Box component="span" sx={{ flexShrink: 0 }}>{' · '}</Box>
            <Box component="span" sx={ELLIPSIS}><Stamp stamp={p.stamp} /></Box>
          </Typography>
        )}
        {waits.length > 0 && <WaitsOn waits={waits} />}
        {p.lastActivity && <LastActivity activity={p.lastActivity} now={now} />}
        {!compact && <DispatchButton fleet={fleet} p={p} />}
      </CardContent>
    </Card>
  );
}

// A card shows its cell: label when it is not its column's own. In Backlog
// there is none to show. In Blocked a card shows a known label other than
// cell:blocked; the fault chip names an unknown one. Under Merged it shows any
// label but cell:merged.
const CANONICAL = { queued: 'cell:queued', active: 'cell:active', review: 'cell:awaiting-review', merged: 'cell:merged' };
function showLabelIn(key) {
  if (key === 'backlog') return () => false;
  if (key === 'blocked') return p => !isBlocked(p.status) && columnOf(p.status) !== null;
  return p => !isBlocked(p.status) && p.status !== CANONICAL[key];
}

// items are { fleet, p }; dispatch maps a fleet id to its dispatch state, and
// unblock a fleet id to its unblock read (Blocked only). now is the Board's
// clock (useClock); compact is the Board's card density.
function Cards({ items, dispatch, showLabel, showFault = false, showFleet, unblock = {}, onDecide, now, compact }) {
  return (
    <Stack spacing={0.75}>
      {items.map(({ fleet, p }) => (
        <PackageCard
          key={`${fleet.id}/${p.issue}`}
          fleet={fleet}
          p={p}
          dispatchState={dispatch[fleet.id] || { status: 'loading' }}
          showLabel={showLabel(p)}
          showFault={showFault}
          showFleet={showFleet}
          unblock={unblock[fleet.id]}
          onDecide={onDecide}
          now={now}
          compact={compact}
        />
      ))}
    </Stack>
  );
}

// A column (G0.10): its header, with the count, then its cards, oldest
// activity first. With maxHeight (px) the column is no taller than that: the
// cards scroll on their own under the header, which is outside the part that
// scrolls and so stays where it is. The scrollbar is there only when the cards
// are taller than the room (overflow-y: auto).
function Column({ label, items, maxHeight, ...rest }) {
  return (
    <Box
      component="section"
      aria-label={label}
      sx={{ flex: 1, minWidth: 240, display: 'flex', flexDirection: 'column', minHeight: 0 }}
      style={maxHeight === undefined ? undefined : { maxHeight }}
    >
      <Typography variant="h6" component="h3" sx={{ mb: 1, flexShrink: 0 }}>{`${label} (${items.length})`}</Typography>
      <Box data-column-scroll sx={{ flex: '0 1 auto', minHeight: 0, overflowY: 'auto' }}>
        <Cards items={oldestFirst(items)} {...rest} />
      </Box>
    </Box>
  );
}

// The least a column is given, however little the window leaves: a card or
// two. Below that the page scrolls instead.
export const MIN_COLUMN_HEIGHT = 200;

// The height a column may take (G0.10), in px: from the top of the columns'
// row to the bottom of the window, less what is under the row and stays on the
// page with it: the rest of the Board (the Merged toggle, Not a package), the
// padding of what the Board is in, and the row's own horizontal scrollbar. So
// a long column scrolls on its own and the page does not grow with it. It is
// measured after each render, and when the window or the Board changes size;
// none of what is measured depends on the columns' own height.
function useColumnMaxHeight(boardRef, rowRef) {
  const [max, setMax] = useState(undefined);
  // The number last set.
  const measured = useRef(undefined);
  const measure = () => {
    const board = boardRef.current;
    const row = rowRef.current;
    if (!board || !row) return;
    const rowBox = row.getBoundingClientRect();
    let under = board.getBoundingClientRect().bottom - rowBox.bottom;
    for (let el = board.parentElement; el && el !== document.documentElement; el = el.parentElement) {
      const style = window.getComputedStyle(el);
      under += (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.borderBottomWidth) || 0) + (parseFloat(style.marginBottom) || 0);
    }
    const scrollbar = row.offsetHeight - row.clientHeight;
    const top = rowBox.top + window.scrollY;
    const room = Math.floor(window.innerHeight - top - under - scrollbar);
    const next = Math.max(MIN_COLUMN_HEIGHT, room);
    // State is set only for a new number. Setting the same one again is not
    // always free in React (it can render once more), and this runs after
    // every render: under the shell that became a render loop.
    if (Object.is(next, measured.current)) return;
    measured.current = next;
    setMax(next);
  };
  // After every render: what is above the row (alerts, the shell's tiles) or
  // under it (Merged opened) may have changed.
  useLayoutEffect(measure);
  useEffect(() => {
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    if (observer) {
      observer.observe(boardRef.current);
      observer.observe(document.body);
    }
    return () => {
      window.removeEventListener('resize', measure);
      if (observer) observer.disconnect();
    };
    // measure reads refs and the window only.
  }, []);
  return max;
}

// Merged packages are history: a section under the columns, collapsed unless
// merged=1 is in the URL. Opened, it is scrolled into view.
function MergedSection({ items, open, onToggle, ...rest }) {
  const ref = useRef(null);
  const listId = useId();
  useEffect(() => {
    if (open && ref.current && typeof ref.current.scrollIntoView === 'function') ref.current.scrollIntoView({ block: 'start' });
  }, [open]);
  return (
    <Box component="section" aria-label="Merged" id={MERGED_SECTION_ID} ref={ref} sx={{ mt: 3 }}>
      <Button size="small" aria-expanded={open} aria-controls={listId} onClick={onToggle}>
        {`${open ? 'Hide' : 'Show'} Merged (${items.length})`}
      </Button>
      {open && (
        <Box id={listId} sx={{ mt: 1, maxWidth: 480 }}>
          <Cards items={items} showLabel={showLabelIn('merged')} {...rest} />
        </Box>
      )}
    </Box>
  );
}

// Each fleet's dispatch history, keyed by fleet id. A GitHub peer's sessions
// are on its own machine: there is no dispatch history to read here. A drop
// fleet's snapshot carries its sessions, read as a local fleet's are.
const githubPeer = f => f.peer && !f.drop;
function useDispatches(fleets) {
  const [dispatch, setDispatch] = useState({});
  const key = fleets.map(f => `${f.id}:${githubPeer(f) ? 1 : 0}`).join(',');
  useEffect(() => {
    let live = true;
    const set = (id, state) => { if (live) setDispatch(d => ({ ...d, [id]: state })); };
    setDispatch(Object.fromEntries(fleets.map(f => [f.id, { status: githubPeer(f) ? 'peer' : 'loading' }])));
    for (const f of fleets) {
      if (githubPeer(f)) continue;
      get(`/api/fleets/${encodeURIComponent(f.id)}/sessions`).then(
        s => set(f.id, { status: 'ok', dispatches: (s && s.dispatches) || {} }),
        e => set(f.id, { status: 'error', error: e }),
      );
    }
    return () => { live = false; };
    // key names every fleet and whether it is a GitHub peer: the reads depend on nothing else.
  }, [key]);
  return dispatch;
}

// Each fleet's unblock list (GET /api/fleets/:id/unblock), keyed by fleet id:
// read once per fleet per Board load, as useDispatches reads sessions, and
// again when reread() is called (the wizard closed: its items may be decided).
// A drop fleet's is read too: the server answers its snapshot's decision
// alarms, read-only. A GitHub peer's is not: its list is on its own machine,
// and the server answers none (src/ui/routes/unblock.js peerAnswer). An absent
// entry is a read not made or not yet answered; a re-read keeps the last
// answer until the new one arrives.
function useUnblocks(fleets) {
  const [unblock, setUnblock] = useState({});
  const [reload, setReload] = useState(0);
  const key = fleets.map(f => `${f.id}:${githubPeer(f) ? 1 : 0}`).join(',');
  useEffect(() => {
    let live = true;
    const set = (id, state) => { if (live) setUnblock(u => ({ ...u, [id]: state })); };
    for (const f of fleets) {
      if (githubPeer(f)) continue;
      getUnblock(f.id).then(
        data => set(f.id, { status: 'ok', data }),
        error => set(f.id, { status: 'error', error }),
      );
    }
    return () => { live = false; };
    // key names every fleet and whether it is a GitHub peer: the reads depend on nothing else but reload.
  }, [key, reload]);
  return [unblock, () => setReload(n => n + 1)];
}

// One fleet's board, or with all (the shell's "All fleets" entries) one board
// of every fleet's packages, each card naming its fleet. A fleet whose
// packages did not load shows its error above the columns.
export default function Board({ fleet, packages, all }) {
  const loaded = all ? all.filter(e => e.status === 'ok') : [{ fleet, data: packages }];
  const failed = all ? all.filter(e => e.status === 'error') : [];
  const dispatch = useDispatches(loaded.map(e => e.fleet));
  // G0.9: the clock each card's last activity is relative to.
  const now = useClock();
  // G0.8: the unblock lists, for the decision a Blocked card waits on. A
  // failed read is not shown here: the header's Unblock entry names it.
  const [unblock, rereadUnblock] = useUnblocks(loaded.map(e => e.fleet));
  // The wizard a card's link opened: { fleet, data, item }. data is the list
  // as it was read then, so a re-read does not change the open wizard's steps.
  const [wizard, setWizard] = useState(null);
  const decide = (f, item) => setWizard({ fleet: f, data: unblock[f.id].data, item: item.id });
  const wizardEntry = wizard ? loaded.find(e => e.fleet.id === wizard.fleet.id) : null;
  // Not a package shown is other=1 in the URL fragment (urlState.js), written
  // in place, so a reload keeps it.
  const [params, setParams] = useUrlParams();
  const showOther = params.other === '1';
  const toggleOther = () => setParams({ other: showOther ? null : '1' });
  // Merged shown is merged=1, the same way; the Merged tile sets it too.
  const showMerged = params.merged === '1';
  const toggleMerged = () => setParams({ merged: showMerged ? null : '1' });
  // G0.10: compact cards are cards=compact, the same way; detailed, the
  // default, is no parameter. Any other value is detailed.
  const compact = params.cards === 'compact';
  const boardRef = useRef(null);
  const rowRef = useRef(null);
  const columnMaxHeight = useColumnMaxHeight(boardRef, rowRef);

  const byColumn = Object.fromEntries(COLUMNS.map(c => [c.key, []]));
  const other = [];
  const merged = [];
  for (const e of loaded) {
    for (const p of e.data.packages) {
      const place = placeOf(p);
      if (place === null) continue;
      const list = place === 'other' ? other : place === 'merged' ? merged : byColumn[place];
      list.push({ fleet: e.fleet, p });
    }
  }
  const errors = loaded.filter(e => dispatch[e.fleet.id] && dispatch[e.fleet.id].status === 'error');
  const showFleet = Boolean(all);

  return (
    <Box ref={boardRef}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 2 }}>
        <Typography variant="h5" component="h2">Board</Typography>
        <FormControlLabel
          control={<Switch size="small" checked={compact} onChange={e => setParams({ cards: e.target.checked ? 'compact' : null })} />}
          label="Compact cards"
          sx={{ mr: 0 }}
        />
      </Stack>
      {failed.map(e => (
        <Alert key={e.fleet.id} severity="error" sx={{ mb: 2 }}>{`fleet ${e.fleet.id}: ${e.error.message}`}</Alert>
      ))}
      {errors.map(e => (
        <Alert key={e.fleet.id} severity="error" sx={{ mb: 2 }}>
          {all ? `fleet ${e.fleet.id}: ${dispatch[e.fleet.id].error.message}` : dispatch[e.fleet.id].error.message}
        </Alert>
      ))}
      <Stack ref={rowRef} direction="row" spacing={2} sx={{ overflowX: 'auto', alignItems: 'flex-start' }}>
        {COLUMNS.map(c => (
          <Column
            key={c.key}
            label={c.label}
            items={byColumn[c.key]}
            maxHeight={columnMaxHeight}
            compact={compact}
            dispatch={dispatch}
            showFleet={showFleet}
            showLabel={showLabelIn(c.key)}
            showFault={c.key === 'blocked'}
            unblock={unblock}
            onDecide={decide}
            now={now}
          />
        ))}
      </Stack>
      {wizard && (
        <UnblockWizard
          open
          fleetId={wizard.fleet.id}
          data={wizard.data}
          lock={wizardEntry && wizardEntry.data ? wizardEntry.data.lock : undefined}
          initialItem={wizard.item}
          onClose={() => { setWizard(null); rereadUnblock(); }}
        />
      )}
      <MergedSection items={merged} open={showMerged} onToggle={toggleMerged} dispatch={dispatch} showFleet={showFleet} now={now} compact={compact} />
      {other.length > 0 && (
        <Box sx={{ mt: 3 }}>
          <Button size="small" aria-expanded={showOther} onClick={toggleOther}>
            {`${showOther ? 'Hide' : 'Show'} Not a package (${other.length})`}
          </Button>
          {showOther && (
            <Box sx={{ mt: 1 }}>
              <Column label="Not a package" items={other} dispatch={dispatch} showFleet={showFleet} showLabel={() => false} now={now} compact={compact} />
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}
Board.allFleets = true;
