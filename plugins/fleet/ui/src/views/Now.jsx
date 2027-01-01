import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { get, getActivity, getInbox } from '../api.js';
import { attention } from '../attention.js';
import { statusOf } from '../status.js';
import { localTime } from '../time.js';
import { writeParams } from '../urlState.js';
import Loading from '../components/Loading.jsx';
import Needs, { sessionMark } from '../components/now/Needs.jsx';
import Running from '../components/now/Running.jsx';
import Since, { useSeen } from '../components/now/Since.jsx';
import Status from '../components/now/Status.jsx';
import UnblockWizard from '../components/unblock/UnblockWizard.jsx';

// The Now view (A0.5): what needs the operator, what runs and what changed,
// on one page, across the fleets it is given.
//
//   <Now fleets={[...]} />   the entries of GET /api/fleets the shell shows: all
//                            of them (All fleets), or the one picked. A closed
//                            fleet is not among them unless the shell shows it.
//
// The page, from the top:
//   Status                 each fleet's answer to `status?` (A0.6, status.js)
//   Needs you (n)          the items of attention.js (A0.2), components/now/Needs.jsx
//   Running                the live workers and each fleet's last cycle (A0.4)
//   Since you last looked  the events since the operator's mark (A0.3, A0.4)
// The page title carries the count of Needs you while the view is shown:
// `(3) Nodots Agent Fleet`.
//
// The view is standalone: it makes its own reads, and the shell gives it no
// packages and shows no summary tiles over it.
//   GET /api/inbox, GET /api/activity?since=<the mark>
//   per fleet, what the fleet answers (src/ui/peers.js):
//     a fleet of this machine  packages, sessions, config, blockers, cycles?limit=1
//     a drop fleet             packages, sessions, cycles?limit=1
//     a GitHub peer            packages
//   A read a fleet does not have is not made; its place is null, "not known
//   here", as attention.js and status.js take it.
// They are made when the view opens, when the fleets or the mark change,
// every REFRESH_MS while the page is visible, when it becomes visible again,
// and after the wizard closes. A read that fails keeps the answer of the last
// one that did not, and the page says so (`Not read again: ...`); with no
// earlier answer it is a failed read, { error }, which the blocks show as one.
//
// Choosing an option of a decision opens the unblock wizard at that item with
// that option; the latch opens it at the latch. The wizard works on the list
// it was opened with, so a read made while it is open does not move it.
//
// Each item has the buttons that clear it (A1.3, components/now/Needs.jsx).
// When an action's dialog is closed after a run, the page reads again with the
// packages fresh (refresh=1; the server caches them for 30 seconds), so the item
// leaves or changes whatever the run answered, a refusal included. While an
// action dialog is open a timed read waits, so the item does not leave under it.

// How often the page is read again while it is visible: the shell's own
// interval (App.jsx REFRESH_MS). The shell imports this view, so the number is
// written here too.
export const REFRESH_MS = 30 * 1000;
export const TITLE = 'Nodots Agent Fleet';

// The reads each kind of fleet answers, by the name the page gives them.
const LOCAL_READS = ['packages', 'sessions', 'config', 'blockers', 'cycles'];
const DROP_READS = ['packages', 'sessions', 'cycles'];
const PEER_READS = ['packages'];
const readsOf = fleet => (fleet.drop ? DROP_READS : fleet.peer ? PEER_READS : LOCAL_READS);
// fresh: the packages are read with refresh=1, past the server's 30-second cache.
const pathOf = (id, read, fresh = false) => `/api/fleets/${encodeURIComponent(id)}/${read}${read === 'cycles' ? '?limit=1' : read === 'packages' && fresh ? '?refresh=1' : ''}`;
const keyOf = (id, read) => `${id}/${read}`;
// A fleet id has no newline (src/ui/model.js fleetIds), so the joined ids name the list.
const idsOf = fleets => fleets.map(f => f.id).join('\n');

// readAll(fleets, since) -> Promise<[[key, { value } | { error }], ...]>: every
// read of the page, each its own answer or error message. Never rejects.
function readAll(fleets, since, fresh) {
  const jobs = [
    ['inbox', getInbox()],
    ['activity', getActivity(since)],
    ...fleets.flatMap(f => readsOf(f).map(read => [keyOf(f.id, read), get(pathOf(f.id, read, fresh))])),
  ];
  return Promise.all(jobs.map(([key, job]) => job.then(
    value => [key, { value }],
    error => [key, { error: (error && error.message) || String(error) }],
  )));
}

// The slots after a round of reads. A slot is { value, at, error }: the last
// answer read and when, and the newest read's error or null. A read that
// failed keeps the slot's value. The activity is read for a window: an answer
// for another window is not kept.
function settle(prev, results, { at, since, ids }) {
  const slots = {};
  for (const [key, r] of results) {
    const before = key === 'activity' && prev.since !== since ? undefined : prev.slots[key];
    slots[key] = r.error === undefined
      ? { value: r.value, at, error: null }
      : { value: before ? before.value : undefined, at: before ? before.at : null, error: r.error };
  }
  return { slots, since, ids, now: at };
}

// What a block is given for a slot: its answer, or { error } when it has none.
function answerOf(slot) {
  if (!slot) return undefined;
  return slot.value !== undefined ? slot.value : { error: slot.error };
}

// The newest cycle record of a cycles answer, null for none, or { error }.
function lastCycleOf(answer) {
  if (answer === undefined || answer === null) return answer;
  if (typeof answer.error === 'string') return answer;
  if (!Array.isArray(answer.cycles)) return { error: 'the cycles answer has no list of records' };
  return answer.cycles[0] || null;
}

// "inbox", "activity", or "<fleet> <read>" for a slot's key.
const readName = key => (key.includes('/') ? key.replace('/', ' ') : key);

function Section({ title, label, children }) {
  const id = useId();
  return (
    <Box component="section" aria-label={label} aria-labelledby={title ? id : undefined}>
      {title && <Typography id={id} variant="h6" component="h3" sx={{ mb: 1 }}>{title}</Typography>}
      {children}
    </Box>
  );
}

export default function Now({ fleets }) {
  if (!Array.isArray(fleets)) throw new TypeError('Now: fleets must be the entries of GET /api/fleets the shell shows');
  const seen = useSeen();
  const ids = idsOf(fleets);
  const [state, setState] = useState({ slots: {}, since: null, ids: null, now: null });
  const [wizard, setWizard] = useState(null);
  const needsId = useId();
  const needsRef = useRef(null);

  // The newest fleets and window, for a read started by a timer.
  const wanted = useRef({ fleets, since: seen.since });
  wanted.current = { fleets, since: seen.since };
  const live = useRef(true);
  const busy = useRef(false);
  const queued = useRef(false);
  // The next round reads the packages fresh (refresh=1): an action was run.
  const freshNext = useRef(false);
  // How many action dialogs are open. A timed read waits for them to close: a
  // merged PR's item would leave, and take its dialog and the result with it.
  const dialogs = useRef(0);
  // The sessions answers on the page, for the mark a send-back is made at.
  const shownSessions = useRef(null);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  // read(must, fresh): one round of reads. While one is in flight, a timed read
  // is skipped and one that must be made (the fleets or the window changed, the
  // wizard closed, an action ran) runs when it ends.
  const read = useCallback((must, fresh = false) => {
    if (fresh) freshNext.current = true;
    if (!must && !fresh && dialogs.current > 0) return;
    if (busy.current) {
      if (must || fresh) queued.current = true;
      return;
    }
    busy.current = true;
    const { fleets: list, since } = wanted.current;
    const reread = freshNext.current;
    freshNext.current = false;
    readAll(list, since, reread).then(results => {
      busy.current = false;
      if (!live.current) return;
      setState(prev => settle(prev, results, { at: Date.now(), since, ids: idsOf(list) }));
      if (queued.current) {
        queued.current = false;
        read(true);
      }
    });
  }, []);

  // The items sent back: { <item key>: { head, session } }, as they were when it
  // was sent. An item says so until its head or its session is not that.
  const [sentBack, setSentBack] = useState({});
  const onBusy = useCallback(open => { dialogs.current = Math.max(0, dialogs.current + (open ? 1 : -1)); }, []);
  // An action's dialog was closed after a run: read again, fresh. A send-back
  // that wrote its comment (exit 0) is remembered. A refusal (a 409) reads the
  // item again, and its reason was in the dialog.
  const settled = useCallback((item, action, answer) => {
    if (action === 'send-back' && answer.result && answer.result.exit === 0 && item.pr) {
      const answered = shownSessions.current && shownSessions.current[item.fleet];
      const mark = sessionMark(answered && answered.sessions, item.issue);
      setSentBack(prev => ({ ...prev, [item.key]: { head: item.pr.head, session: mark } }));
    }
    read(true, true);
  }, [read]);

  useEffect(() => { read(true); }, [read, ids, seen.since]);

  useEffect(() => {
    const timed = () => { if (document.visibilityState !== 'hidden') read(false); };
    const timer = setInterval(timed, REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') read(false); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [read]);

  // The answers are of these fleets: until a round for them lands, the page waits.
  const ready = state.ids === ids && state.now !== null;
  const { slots, now } = state;

  const data = useMemo(() => {
    if (!ready) return null;
    const perFleet = read => Object.fromEntries(fleets.map(f => [f.id, readsOf(f).includes(read) ? answerOf(slots[keyOf(f.id, read)]) : null]));
    const packages = perFleet('packages');
    const sessions = perFleet('sessions');
    const configs = perFleet('config');
    const blockers = perFleet('blockers');
    const cycles = perFleet('cycles');
    const lastCycles = Object.fromEntries(fleets.map(f => [f.id, lastCycleOf(cycles[f.id])]));
    const inbox = answerOf(slots.inbox);
    const needs = attention({ fleets, inbox, packages, sessions, configs, blockers, now });
    const statuses = fleets.map(fleet => ({
      fleet,
      status: statusOf({ fleet, packages: packages[fleet.id], sessions: sessions[fleet.id], attention: needs, lastCycle: lastCycles[fleet.id], now }),
    }));
    // The reads kept from an earlier round: the newest failed.
    const kept = Object.entries(slots).filter(([, s]) => s.error !== null && s.value !== undefined).map(([key, s]) => ({ key, error: s.error, at: s.at }));
    return { packages, sessions, configs, blockers, lastCycles, inbox, needs, statuses, kept };
  }, [ready, fleets, slots, now]);

  shownSessions.current = data ? data.sessions : null;
  const count = data ? data.needs.items.length : 0;
  useEffect(() => {
    document.title = count > 0 ? `(${count}) ${TITLE}` : TITLE;
    return () => { document.title = TITLE; };
  }, [count]);

  const openWorkers = useCallback(id => writeParams({ view: 'workers', fleet: id }, { push: true }), []);

  // "<n> for you" in the Status block: the fleet's first item in Needs you.
  const showNeeds = useCallback(id => {
    const root = needsRef.current;
    if (!root) return;
    const item = [...root.querySelectorAll('li[data-kind]')].find(li => li.getAttribute('data-fleet') === id);
    if (!item) return;
    if (typeof item.scrollIntoView === 'function') item.scrollIntoView({ block: 'center' });
    item.focus({ preventScroll: true });
  }, []);

  // The wizard over one fleet's items, as the inbox lists them now.
  const decide = (item, option) => {
    const inbox = data.inbox;
    setWizard({
      fleetId: item.fleet,
      item: item.item.id,
      option,
      data: { fleet: item.fleet, readOnly: false, items: inbox.items.filter(i => i && i.fleet === item.fleet) },
    });
  };
  const closeWizard = () => {
    setWizard(null);
    read(true);
  };
  // The cycle lock of the wizard's fleet, as the newest inbox read gives it.
  const inboxNow = slots.inbox && slots.inbox.value;
  const wizardEntry = wizard && inboxNow && Array.isArray(inboxNow.fleets) ? inboxNow.fleets.find(f => f && f.id === wizard.fleetId) : null;

  let body;
  if (!data) body = <Loading label="loading" />;
  else {
    const activity = slots.activity;
    const shown = new Set(fleets.map(f => f.id));
    let since;
    if (activity.value === undefined) since = <Alert severity="error" sx={{ overflowWrap: 'anywhere' }}>{`activity: not read: ${activity.error}`}</Alert>;
    else if (!Array.isArray(activity.value.events)) since = <Alert severity="error">activity: not read: the answer has no list of events</Alert>;
    else {
      since = (
        <Since
          events={activity.value.events.filter(e => e && shown.has(e.fleet))}
          reads={(Array.isArray(activity.value.fleets) ? activity.value.fleets : []).filter(r => r && shown.has(r.id))}
          fleets={fleets}
          packages={data.packages}
          since={state.since}
          marked={seen.marked}
          kept={seen.kept}
          now={now}
          onMarkSeen={seen.markSeen}
        />
      );
    }
    body = (
      <Stack spacing={4}>
        {data.kept.length > 0 && (
          <Stack spacing={1}>
            {data.kept.map(k => (
              <Alert key={k.key} severity="warning" sx={{ overflowWrap: 'anywhere' }}>{`Not read again: ${readName(k.key)}: ${k.error}. Shown as read ${localTime(k.at)}.`}</Alert>
            ))}
          </Stack>
        )}
        <Section label="Status">
          <Status entries={data.statuses} onNeedsYou={showNeeds} />
        </Section>
        <Box ref={needsRef}>
          <Needs
            items={data.needs.items}
            unread={data.needs.unread}
            stale={data.kept.length > 0}
            fleets={fleets}
            packages={data.packages}
            sessions={data.sessions}
            configs={data.configs}
            sentBack={sentBack}
            blockers={data.blockers}
            now={now}
            onDecide={decide}
            onSettled={settled}
            onBusy={onBusy}
            onOpenWorkers={openWorkers}
            headingId={needsId}
          />
        </Box>
        <Section title="Running">
          <Running fleets={fleets} packages={data.packages} sessions={data.sessions} configs={data.configs} lastCycles={data.lastCycles} now={now} onOpenWorkers={openWorkers} />
        </Section>
        <Section title="Since you last looked">
          {state.since === seen.since ? since : <Loading label="loading" rows={2} />}
        </Section>
      </Stack>
    );
  }

  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Now</Typography>
      {body}
      {wizard && (
        <UnblockWizard
          open
          fleetId={wizard.fleetId}
          data={wizard.data}
          lock={wizardEntry && wizardEntry.lock ? wizardEntry.lock : undefined}
          initialItem={wizard.item}
          initialOption={wizard.option}
          onClose={closeWizard}
        />
      )}
    </Box>
  );
}

// The shell's contract for this view (App.jsx): it reads its own data, so it
// takes the fleets shown and no packages, and has no summary tiles over it;
// and a URL that names it with no fleet opens it on All fleets.
Now.standalone = true;
Now.allFleetsDefault = true;
