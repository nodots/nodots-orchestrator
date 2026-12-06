import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { get } from '../api.js';
import Loading from '../components/Loading.jsx';
import ActionButton from '../components/actions/ActionButton.jsx';
import { fleetItems, liveOf, packageItems, sortItems } from '../attention.js';

// The landing view: what needs a person (the attention queue), and what the
// fleet is doing now (the live strip). It reads each fleet's packages,
// sessions, alarms, cycles and config, and reads them again every REFRESH_MS.
// A peer fleet runs on another machine: its packages are read, its run state
// is not.
export const REFRESH_MS = 30000;
const DEFAULT_LIMIT = 3; // config.js noMovementLimit default

const enc = encodeURIComponent;
const settle = p => p.then(data => ({ ok: true, data }), error => ({ ok: false, error }));

// known: the packages the shell already read, used on the first read only.
async function readFleet(fleet, known) {
  const base = `/api/fleets/${enc(fleet.id)}`;
  const [packages, sessions, alarms, cycles, config] = await Promise.all([
    known ? Promise.resolve({ ok: true, data: known }) : settle(get(`${base}/packages`)),
    ...(fleet.peer ? [null, null, null, null].map(() => Promise.resolve({ ok: false, error: null }))
      : [settle(get(`${base}/sessions`)), settle(get(`${base}/alarms`)), settle(get(`${base}/cycles`)), settle(get(`${base}/config`))]),
  ]);
  return { fleet, packages, sessions, alarms, cycles, config };
}

function ago(iso, now) {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso);
  const m = Math.round(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min ago`;
}

function PrLink({ pr }) {
  const text = `${pr.repo}#${pr.number}`;
  // A tracker URL is untrusted: only http(s) becomes a link.
  return typeof pr.url === 'string' && /^https?:\/\//i.test(pr.url)
    ? <Link href={pr.url} target="_blank" rel="noreferrer">{text}</Link>
    : <span>{text}</span>;
}

const KIND_LABEL = {
  alarm: 'alarm', latched: 'stopped', streak: 'no movement', 'ci-failing': 'fix CI', 'stamp-stale': 'stale stamp',
  blocked: 'decide', stalled: 'stalled', scope: 'scope', merge: 'merge', 'outside-dep': 'outside dependency',
};

// A link out, as a button. Only http(s) is ever a link.
function Out({ href, children }) {
  if (typeof href !== 'string' || !/^https?:\/\//i.test(href)) return null;
  return <Button size="small" variant="outlined" href={href} target="_blank" rel="noreferrer">{children}</Button>;
}

const gh = (repo, rest) => `https://github.com/${repo}${rest}`;
const sha7 = sha => String(sha || '').slice(0, 7);

// The buttons that deal with an item: an action through its route, behind a
// confirm dialog, or a link to where the person acts. A peer fleet runs on
// another machine: its items get links only.
function ItemActions({ item, fleet, onDone, onView }) {
  const own = !fleet.peer;
  const p = item.pkg;
  const pr = item.pr;
  const repo = (pr && pr.repo) || (fleet.targets && fleet.targets[0]) || fleet.repo;
  const run = (action, spec, body) => own && (
    <ActionButton key={action} fleetId={fleet.id} action={action} spec={spec} body={body} onDone={onDone} buttonProps={{ size: 'small', variant: 'contained' }} />
  );
  const relaunch = (label, reason) => run('relaunch', {
    label, progress: `relaunching ${p.id}`,
    confirm: () => `Start a worker on ${p.id} (#${p.issue}) at the head of ${p.branch || 'its branch'}? It runs fleet relaunch: the same checks as a cycle's launch, and a comment on the issue.`,
    reason,
  }, { issue: p.issue });
  const buttons = [];
  switch (item.kind) {
    case 'merge':
      buttons.push(run('merge', {
        label: 'Merge PR', progress: `merging ${pr.repo}#${pr.number}`,
        confirm: () => `Merge ${pr.repo}#${pr.number} at ${sha7(pr.head)}? Every check passed at that commit; a push since this read fails the merge.`,
      }, { issue: p.issue }), <Out key="pr" href={pr.url}>Open PR</Out>);
      break;
    case 'ci-failing':
      buttons.push(run('rerun-checks', {
        label: 'Rerun failed checks', progress: `rerunning checks on ${pr.repo}#${pr.number}`,
        confirm: () => `Rerun the failed workflow runs on ${pr.repo}#${pr.number} at ${sha7(pr.head)}? For a check that failed by chance.`,
      }, { issue: p.issue }), relaunch('Send to worker', { label: 'What to fix', helper: 'Reaches the worker with its prompt, and is commented on the issue.', prefix: 'CI fails on the PR: ' }),
      <Out key="checks" href={pr.url && `${pr.url}/checks`}>Open checks</Out>);
      break;
    case 'stamp-stale':
      buttons.push(run('cycle'), <Out key="pr" href={pr.url}>Open PR</Out>);
      break;
    case 'blocked':
      buttons.push(<Out key="branch" href={p.branch && gh(repo, `/tree/${p.branch}`)}>Open BLOCKER.md</Out>,
        relaunch('Answer and relaunch', { label: 'Your answer', helper: 'Reaches the worker, which removes BLOCKER.md and goes on; it is commented on the issue.', prefix: 'BLOCKER.md answered: ' }));
      break;
    case 'stalled':
      buttons.push(relaunch('Relaunch worker', { label: 'Reason', helper: 'Why the worker goes back; it reaches the worker and the issue.', prefix: '' }));
      break;
    case 'scope':
      buttons.push(run('fix-scope', {
        label: 'Fix issue', progress: `fixing ${p.id}`,
        confirm: () => `Fix the SCOPE.json of ${p.id} (#${p.issue})? fleet fix-scope rewrites each value the fleet does not accept to the one it names, such as single-worker to solo, writes the issue and comments each change. A problem it cannot settle is left and named.`,
      }, { issue: p.issue }), <Out key="issue" href={gh(fleet.repo, `/issues/${p.issue}`)}>Open issue</Out>);
      break;
    case 'outside-dep':
      for (const b of item.branches || []) buttons.push(<Out key={b} href={gh(repo, `/pulls?q=${encodeURIComponent(`is:pr head:${b}`)}`)}>{`Open PR on ${b}`}</Out>);
      break;
    case 'latched':
      buttons.push(run('resume'));
      break;
    case 'streak':
      buttons.push(run('dry-run'));
      break;
    case 'alarm':
      if (onView) buttons.push(<Button key="alarms" size="small" variant="outlined" onClick={() => onView('alarms')}>Open in Alarms</Button>);
      break;
    default:
  }
  const shown = buttons.filter(Boolean);
  return shown.length ? <Stack direction="row" spacing={1} sx={{ mt: 1, flexWrap: 'wrap', rowGap: 1 }}>{shown}</Stack> : null;
}

function AttentionItem({ item, showFleet, fleet, onDone, onView }) {
  return (
    <Card component="li" variant="outlined" aria-label={`${KIND_LABEL[item.kind]}: ${item.title}`} sx={{ listStyle: 'none' }}>
      <CardContent sx={{ '&:last-child': { pb: 2 } }}>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5, flexWrap: 'wrap' }}>
          <Chip size="small" color={item.level} label={KIND_LABEL[item.kind]} />
          <Typography variant="subtitle2" component="span">{item.title}</Typography>
          {item.pkg && <Typography variant="body2" component="span" color="text.secondary">{item.pkg.title}</Typography>}
          {showFleet && <Chip size="small" variant="outlined" color="primary" label={`fleet ${item.fleetId}`} />}
        </Stack>
        <Typography variant="body2">{item.reason}</Typography>
        {item.pr && <Typography variant="body2"><PrLink pr={item.pr} /></Typography>}
        {fleet && <ItemActions item={item} fleet={fleet} onDone={onDone} onView={onView} />}
      </CardContent>
    </Card>
  );
}

function Live({ entry, now, showFleet }) {
  const live = liveOf({
    packages: entry.packages.ok ? entry.packages.data : null,
    sessions: entry.sessions && entry.sessions.ok ? entry.sessions.data : null,
    cycles: entry.cycles && entry.cycles.ok ? entry.cycles.data : null,
  });
  const c = live.lastCycle;
  return (
    <Box component="section" aria-label={`now: ${entry.fleet.id}`} sx={{ mb: 2 }}>
      {showFleet && <Typography variant="subtitle1" component="h4">{`fleet ${entry.fleet.id} (${entry.fleet.repo} #${entry.fleet.epic})`}</Typography>}
      {entry.fleet.peer && <Typography variant="body2" color="text.secondary">a peer fleet: its workers and cycles run on its own machine</Typography>}
      {!entry.fleet.peer && (
        <Typography variant="body2">
          {live.sessions.length
            ? `${live.sessions.length} ${live.sessions.length === 1 ? 'worker' : 'workers'} running: ${live.sessions.map(s => `${s.worker} on ${s.id} #${s.issue} (attempt ${s.attempt}, started ${ago(s.startedAt, now)})`).join('; ')}`
            : 'no worker running'}
        </Typography>
      )}
      {!entry.fleet.peer && (
        <Typography variant="body2">
          {c
            ? `last cycle ${ago(c.at, now)}: ${String(c.outcome).toUpperCase()}${c.dryRun ? ' (dry run)' : ''}${c.counts ? ` · ${c.counts.live} live · WIP free ${c.counts.wipFree}/${c.counts.wipCap} · queued ${c.counts.queued} · active ${c.counts.active} · merged ${c.counts.merged}` : ''}`
            : 'no cycle has run'}
        </Typography>
      )}
      {live.ciRunning.map(r => (
        <Typography key={r.issue} variant="body2">
          {`CI running for ${r.id}: `}<PrLink pr={r.pr} />{` (${r.ci.detail})`}
        </Typography>
      ))}
    </Box>
  );
}

function unread(entry) {
  const names = ['packages', 'sessions', 'alarms', 'cycles', 'config'];
  return names.filter(n => entry[n] && !entry[n].ok && entry[n].error).map(n => `${n}: ${entry[n].error.message}`);
}

function NowBody({ fleets, known, onView }) {
  const [state, setState] = useState({ status: 'loading' });
  // Bumped when an action finishes: the fleets are read again at once, and
  // the shell's packages, read before the action, are not used.
  const [again, setAgain] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const ids = fleets.map(f => f.id).join('\n');

  useEffect(() => {
    let live = true;
    let first = again === 0;
    const read = () => Promise.all(fleets.map(f => readFleet(f, first ? known[f.id] : null))).then(entries => {
      if (!live) return;
      setState({ status: 'ok', entries });
      setNow(Date.now());
    });
    read();
    first = false;
    const t = setInterval(read, REFRESH_MS);
    return () => { live = false; clearInterval(t); };
    // fleets is read through ids: a new array of the same fleets is no change.
  }, [ids, again]);

  const heading = <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Now</Typography>;
  if (state.status === 'loading') return <Box>{heading}<Loading label="loading now" variant="rows" rows={4} /></Box>;
  const showFleet = fleets.length > 1;
  const items = sortItems(state.entries.flatMap(e => {
    const config = e.config && e.config.ok ? e.config.data : null;
    const limit = config && config.loaded && Number.isFinite(config.loaded.noMovementLimit) ? config.loaded.noMovementLimit : DEFAULT_LIMIT;
    return [
      ...fleetItems(e.fleet.id, {
        sessions: e.sessions && e.sessions.ok ? e.sessions.data : null,
        alarms: e.alarms && e.alarms.ok ? e.alarms.data : null,
        limit,
      }),
      ...(e.packages.ok ? e.packages.data.packages.flatMap(p => packageItems(e.fleet.id, p)) : []),
    ];
  }));
  const errors = state.entries.flatMap(e => unread(e).map(m => `fleet ${e.fleet.id}: ${m}`));

  return (
    <Box>
      {heading}
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>{`Needs attention (${items.length})`}</Typography>
      {items.length === 0
        ? <Alert severity="success" sx={{ mb: 3 }}>Nothing needs a person right now.</Alert>
        : (
          <Stack component="ul" aria-label="needs attention" spacing={1} sx={{ p: 0, m: 0, mb: 3 }}>
            {items.map(i => <AttentionItem key={i.key} item={i} showFleet={showFleet} fleet={fleets.find(f => f.id === i.fleetId)} onDone={() => setAgain(n => n + 1)} onView={onView} />)}
          </Stack>
        )}
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>Running now</Typography>
      {state.entries.map(e => <Live key={e.fleet.id} entry={e} now={now} showFleet={showFleet} />)}
      <Typography variant="caption" color="text.secondary">{`read ${ago(new Date(now).toISOString(), Date.now())}; reads again every ${REFRESH_MS / 1000} s`}</Typography>
      {errors.map(m => <Alert key={m} severity="warning" sx={{ mt: 1 }}>{`could not read ${m}`}</Alert>)}
    </Box>
  );
}

// fleet and packages: one fleet, as the shell renders a view. all: the shell's
// All fleets entries, { fleet, status, data }.
export default function Now({ fleet, packages, all, onView }) {
  const fleets = all ? all.map(e => e.fleet) : fleet ? [fleet] : [];
  const known = all
    ? Object.fromEntries(all.filter(e => e.status === 'ok').map(e => [e.fleet.id, e.data]))
    : fleet && packages ? { [fleet.id]: packages } : {};
  return <NowBody fleets={fleets} known={known} onView={onView} />;
}
Now.allFleets = true;
