import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Typography from '@mui/material/Typography';
import { get } from '../api.js';
import Loading from '../components/Loading.jsx';
import ActionButton from '../components/actions/ActionButton.jsx';
import PermissionEditor from '../components/actions/PermissionEditor.jsx';
import LaneEditor, { coveringForbidden, emptyLane, laneChanged } from '../components/actions/LaneEditor.jsx';
import { commandsIn, coordinatorOnBranch, fleetItems, globsIn, liveOf, optionAction, packageItems, planItems } from '../attention.js';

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
// fresh: read the tracker again past the server's cache, after an action.
async function readFleet(fleet, known, fresh) {
  const base = `/api/fleets/${enc(fleet.id)}`;
  const [packages, sessions, alarms, cycles, config] = await Promise.all([
    known ? Promise.resolve({ ok: true, data: known }) : settle(get(`${base}/packages${fresh ? '?refresh=1' : ''}`)),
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
  blocked: 'decide', stalled: 'stalled', scope: 'scope', merge: 'merge', 'outside-dep': 'outside dependency', waiting: 'waiting', 'in-progress': 'in progress',
};

// A link out, as a button. Only http(s) is ever a link.
function Out({ href, children }) {
  if (typeof href !== 'string' || !/^https?:\/\//i.test(href)) return null;
  return <Button size="small" variant="outlined" href={href} target="_blank" rel="noreferrer">{children}</Button>;
}

const gh = (repo, rest) => `https://github.com/${repo}${rest}`;
const sha7 = sha => String(sha || '').slice(0, 7);

// The options for an item: each a button (an action through its route, behind
// a confirm dialog, or a link out) with what it does, one of them marked
// Recommended with why. A blocked package's options come from its BLOCKER.md
// asks (BlockerOptions). A peer fleet runs on another machine: its items get
// links only.
function Options({ label, options, why }) {
  const shown = options.filter(o => o.node);
  if (!shown.length && !why) return null;
  return (
    <Box sx={{ mt: 1 }}>
      {why && <Typography variant="body2" sx={{ mb: 0.5 }}><b>Recommended: </b>{why}</Typography>}
      <Stack component="ul" aria-label={label} spacing={0.75} sx={{ p: 0, m: 0 }}>
        {shown.map(o => (
          <Stack component="li" key={o.key} direction="row" spacing={1} alignItems="center" sx={{ listStyle: 'none', flexWrap: 'wrap', rowGap: 0.5 }}>
            {o.node}
            {o.recommended && <Chip size="small" color="success" label="Recommended" />}
            <Typography variant="body2" color="text.secondary" component="span">{o.effect}</Typography>
          </Stack>
        ))}
      </Stack>
    </Box>
  );
}

function useActions({ item, fleet, onDone }) {
  const own = !fleet.peer;
  const p = item.pkg;
  const run = (action, spec, body, recommended) => own && (
    <ActionButton key={action} fleetId={fleet.id} action={action} spec={spec} body={body} onDone={onDone}
      buttonProps={{ size: 'small', variant: recommended ? 'contained' : 'outlined' }} />
  );
  const relaunch = (label, reason, recommended) => run('relaunch', {
    label, progress: `relaunching ${p.id}`,
    confirm: () => `Start a worker on ${p.id} (#${p.issue}) at the head of ${p.branch || 'its branch'}? It runs fleet relaunch: the same checks as a cycle's launch, and a comment on the issue.`,
    reason,
    editor: {
      initial: false,
      ready: () => true,
      body: v => (v ? { resetWorktree: true } : {}),
      render: (v, set) => (
        <FormControlLabel sx={{ mt: 1 }} control={<Checkbox size="small" checked={v} onChange={e => set(e.target.checked)} />}
          label={`If its worktree has commits origin lacks, keep them on a backup/ branch and reset to origin/${p.branch || 'the branch'}`} />
      ),
    },
  }, { issue: p.issue }, recommended);
  const editLane = (recommended, allow = []) => {
    const add = allow.filter(g => !(p.allowedPaths || []).includes(g));
    const unforbid = [...new Set(add.flatMap(g => coveringForbidden(g, p.forbiddenPaths || [])))];
    return run('lane', {
      label: 'Edit lane', progress: `changing the lane of ${p.id}`,
      confirm: () => `Change the SCOPE.json paths of ${p.id} (#${p.issue})? fleet lane writes the issue and comments each change; relaunch the worker after it so the new lane reaches the branch.`,
      reason: { label: 'Reason (optional)', helper: 'Commented on the issue with the change.', prefix: '', optional: true },
      editor: {
        initial: { ...emptyLane, allow: add, unforbid },
        ready: v => laneChanged(v) && v.allow.every(g => coveringForbidden(g, p.forbiddenPaths || []).every(f => v.unforbid.includes(f))),
        body: v => ({ allow: v.allow, disallow: v.disallow, unforbid: v.unforbid }),
        render: (v, set) => <LaneEditor allowed={p.allowedPaths || []} forbidden={p.forbiddenPaths || []} value={v} onChange={set} />,
      },
    }, { issue: p.issue }, recommended);
  };
  const coordinator = (recommended, initial = '', onBranch = false) => run('coordinate', {
    label: 'Send to coordinator', progress: `starting a coordinator for ${p.id}`,
    confirm: () => `Start a coordinator session for ${p.id} (#${p.issue})? It works outside the lane with the package's BLOCKER.md and your ask, and comments on the issue when done.`,
    reason: { label: 'What the coordinator should do', helper: 'Reaches the session with the BLOCKER.md, and is commented on the issue.', prefix: '', initial },
    editor: {
      initial: onBranch,
      ready: () => true,
      body: v => ({ onBranch: v }),
      render: (v, set) => (
        <RadioGroup aria-label="where the change goes" value={v ? 'branch' : 'base'} onChange={e => set(e.target.value === 'branch')} sx={{ mt: 1 }}>
          <FormControlLabel value="branch" control={<Radio size="small" />} label={`On ${p.branch || 'the package branch'}: its PR carries the change (stop its worker first)`} />
          <FormControlLabel value="base" control={<Radio size="small" />} label="On a new branch from the base, with its own [COORD] PR" />
        </RadioGroup>
      ),
    },
  }, { issue: p.issue }, recommended);
  const answer = (recommended, initial = '') => relaunch('Answer and relaunch', { label: 'Your answer', helper: 'Reaches the worker, which removes BLOCKER.md and goes on; it is commented on the issue.', prefix: 'BLOCKER.md answered: ', initial }, recommended);
  // The target a package's workers run in: its PR's repo, else the fleet's one target.
  const repo = (item.pr && item.pr.repo) || (fleet.targets && fleet.targets.length === 1 ? fleet.targets[0] : null);
  const allow = (recommended, rules = [], initial = '') => repo && run('allow', {
    label: 'Allow and relaunch', progress: `allowing commands for ${p.id}`,
    confirm: () => `Let every worker of ${repo} run these commands, then relaunch ${p.id} (#${p.issue})? The rules go into the fleet config's targets[].workerAllow (backed up first) and reach claude as --allowedTools; they apply outside the lane, so allow the command, not its program (docker compose, not docker).`,
    reason: { label: 'Your answer', helper: 'Reaches the worker with its prompt, and is commented on the issue.', prefix: 'BLOCKER.md answered: ', initial },
    editor: {
      initial: rules,
      ready: v => v.length > 0,
      body: v => ({ repo, rules: v }),
      render: (v, set) => <PermissionEditor repo={repo} value={v} onChange={set} />,
    },
  }, { issue: p.issue }, recommended);
  return { own, run, relaunch, editLane, coordinator, answer, allow };
}

// One BLOCKER.md ask: its question, each option with the action that carries it
// out, the worker's recommendation, and what waiting costs.
function Ask({ ask, acts, answered }) {
  const effect = {
    wait: 'nothing to press: the package moves when that work merges',
    lane: 'writes the paths into the issue\'s lane; then Answer and relaunch',
    permission: 'lets this repo\'s workers run the command, then relaunches with your answer',
    coordinate: 'a coordinator makes the change outside the lane and opens a [COORD] PR',
    relaunch: 'the worker restarts with this decision in its prompt',
  };
  if (answered) {
    return (
      <Box component="section" aria-label={`ask ${ask.id || ask.question}`} sx={{ mt: 1.5, pl: 1, borderLeft: 3, borderColor: 'success.main' }}>
        <Stack direction="row" spacing={1} alignItems="center">
          <Typography variant="body2"><b>{ask.id ? `${ask.id}: ` : ''}</b>{ask.question}</Typography>
          <Chip size="small" color="success" label={`answered ${ago(answered.at, Date.now())} (${answered.how})`} />
        </Stack>
        <Typography variant="body2" color="text.secondary">{`Decision: ${answered.text}`}</Typography>
      </Box>
    );
  }
  const options = ask.options.map((o, i) => {
    const kind = optionAction(o.text);
    const decided = `${ask.id ? `${ask.id} ` : ''}(${o.key}) ${o.text}`;
    const rec = i === ask.recommended;
    const node = kind === 'wait' ? <Chip size="small" variant="outlined" label="Wait" />
      : kind === 'lane' ? acts.editLane(rec, globsIn(o.text))
        : kind === 'permission' ? acts.allow(rec, commandsIn(o.text), decided)
        : kind === 'coordinate' ? acts.coordinator(rec, `${ask.question} Decided: ${decided}`, coordinatorOnBranch(o.text))
          : acts.answer(rec, decided);
    const eff = kind === 'coordinate' && coordinatorOnBranch(o.text) ? 'a coordinator makes the change on the package branch; the package PR carries it' : effect[kind];
    return { key: o.key, recommended: rec, effect: eff, node: node && <Stack direction="row" spacing={1} alignItems="center"><b>{`(${o.key})`}</b><span>{o.text}</span>{node}</Stack> };
  });
  return (
    <Box component="section" aria-label={`ask ${ask.id || ask.question}`} sx={{ mt: 1.5, pl: 1, borderLeft: 3, borderColor: 'divider' }}>
      <Typography variant="body2"><b>{ask.id ? `${ask.id}: ` : ''}</b>{ask.question}</Typography>
      {ask.costOfWaiting && <Typography variant="body2" color="text.secondary">{`Cost of waiting: ${ask.costOfWaiting}`}</Typography>}
      {options.length
        ? <Options label={`options for ${ask.id || 'the ask'}`} options={options} why={ask.recommendation} />
        : !coordinatorOnBranch(ask.question) ? (
          <Options label={`options for ${ask.id || 'the ask'}`} why={ask.recommendation} options={[
            { key: 'coord', recommended: true, effect: 'a coordinator makes the change on a new branch and opens a [COORD] PR against the base', node: acts.coordinator(true, `${ask.id ? `${ask.id}: ` : ''}${ask.question}`, false) },
            { key: 'answer', effect: effect.relaunch, node: acts.answer(false, `${ask.id ? `${ask.id}: ` : ''}${ask.recommendation || ''}`) },
          ]} />
        ) : (
          <Options label={`options for ${ask.id || 'the ask'}`} why={ask.recommendation} options={[
            { key: 'answer', recommended: true, effect: effect.relaunch, node: acts.answer(true, `${ask.id ? `${ask.id}: ` : ''}${ask.recommendation || ''}`) },
          ]} />
        )}
    </Box>
  );
}

// A blocked package: its BLOCKER.md read and parsed by the server, then its
// asks; with no asks to read, the three general options.
function BlockerOptions({ item, fleet, acts }) {
  const p = item.pkg;
  const [state, setState] = useState({ status: 'loading' });
  useEffect(() => {
    let live = true;
    if (fleet.peer) { setState({ status: 'peer' }); return undefined; }
    get(`/api/fleets/${enc(fleet.id)}/packages/${p.issue}/blocker`).then(
      data => { if (live) setState({ status: 'ok', data }); },
      error => { if (live) setState({ status: 'error', error }); },
    );
    return () => { live = false; };
  }, [fleet.id, fleet.peer, p.issue]);
  const general = (
    <Options label={`options for ${p.id}`} options={[
      { key: 'answer', effect: 'the worker restarts with your answer in its prompt', node: acts.answer(false) },
      { key: 'lane', effect: 'add a path the worker needs to its lane', node: acts.editLane(false) },
      { key: 'allow', effect: 'let workers run a command the repository does not allow, then relaunch', node: acts.allow(false) },
      { key: 'coord', effect: 'a coordinator makes a change outside the lane and opens a [COORD] PR', node: acts.coordinator(false) },
    ]} />
  );
  if (state.status === 'loading') return <Loading label={`reading the BLOCKER.md of ${p.id}`} rows={2} sx={{ mt: 1 }} />;
  if (state.status !== 'ok' || !state.data.blocker) {
    return (
      <>
        {state.status === 'error' && <Alert severity="warning" sx={{ mt: 1 }}>{`BLOCKER.md could not be read: ${state.error.message}`}</Alert>}
        {state.status === 'ok' && <Typography variant="body2" sx={{ mt: 1 }}>{`No BLOCKER.md on origin/${p.branch}.`}</Typography>}
        {general}
      </>
    );
  }
  const b = state.data.blocker;
  return (
    <Box sx={{ mt: 1 }}>
      {b.title && <Typography variant="body2"><b>{b.title}</b></Typography>}
      {b.unblocksWhen && <Typography variant="body2" color="text.secondary">{`Un-blocks when: ${b.unblocksWhen}`}</Typography>}
      {(p.coordinators || []).some(c => c.onBranch) && <Typography variant="body2" color="text.secondary">A coordinator works on the package branch: relaunch waits until it ends.</Typography>}
      {b.asks.length ? b.asks.map((a, i) => <Ask key={a.id || i} ask={a} acts={acts} answered={a.id && state.data.answered ? state.data.answered[a.id] : null} />) : general}
    </Box>
  );
}

function ItemActions({ item, fleet, onDone, onView }) {
  const acts = useActions({ item, fleet, onDone });
  const { own, run, relaunch, editLane } = acts;
  const p = item.pkg;
  const pr = item.pr;
  const repo = (pr && pr.repo) || (fleet.targets && fleet.targets[0]) || fleet.repo;
  const link = (key, href, text, recommended, effect) => ({ key, recommended, effect, node: <Out key={key} href={href}>{text}</Out> });
  let options = [];
  let why = null;
  switch (item.kind) {
    case 'merge':
      why = 'every check passed at the head commit, and the PR is not a draft.';
      options = [
        { key: 'merge', recommended: own, effect: 'merges at the checked commit; a push since this read fails it', node: run('merge', {
          label: 'Merge PR', progress: `merging ${pr.repo}#${pr.number}`,
          confirm: () => `Merge ${pr.repo}#${pr.number} at ${sha7(pr.head)}? Every check passed at that commit; a push since this read fails the merge.`,
        }, { issue: p.issue }, true) },
        link('pr', pr.url, 'Open PR', !own, 'review it first'),
      ];
      break;
    case 'ci-failing':
      why = 'no worker is on it; a worker reads the failing checks, fixes them and pushes.';
      options = [
        { key: 'send', recommended: true, effect: 'the worker restarts with the failure in its prompt', node: relaunch('Send to worker', { label: 'What to fix', helper: 'Reaches the worker with its prompt, and is commented on the issue.', prefix: 'CI fails on the PR: ', initial: `${item.reason.replace(/^CI failing on /, '')}; read the failing checks, fix them and push` }, true) },
        { key: 'rerun', effect: 'for a failure by chance (a timeout, a runner fault); costs CI time', node: run('rerun-checks', {
          label: 'Rerun failed checks', progress: `rerunning checks on ${pr.repo}#${pr.number}`,
          confirm: () => `Rerun the failed workflow runs on ${pr.repo}#${pr.number} at ${sha7(pr.head)}? For a check that failed by chance.`,
        }, { issue: p.issue }) },
        link('checks', pr.url && `${pr.url}/checks`, 'Open checks', false, 'read the failure first'),
      ];
      break;
    case 'stamp-stale':
      why = 'the cycle verifies the PR again at its new head.';
      options = [{ key: 'cycle', recommended: true, effect: 'one coordination cycle, which stamps the new head', node: run('cycle', undefined, undefined, true) }, link('pr', pr.url, 'Open PR', false, 'see what changed')];
      break;
    case 'blocked':
    case 'in-progress':
      return (
        <>
          <BlockerOptions item={item} fleet={fleet} acts={acts} />
          <Options label={`links for ${p.id}`} options={[link('branch', p.branch && gh(repo, `/blob/${p.branch}/.agentic/cells/${p.branch}/BLOCKER.md`), 'Open BLOCKER.md', false, 'the whole file')]} />
        </>
      );
    case 'stalled':
      why = 'the branch is on origin with no worker and no PR; a worker resumes it.';
      options = [{ key: 'relaunch', recommended: true, effect: 'starts a worker at the branch head', node: relaunch('Relaunch worker', { label: 'Reason', helper: 'Why the worker goes back; it reaches the worker and the issue.', prefix: '', initial: 'the previous session ended without a PR; resume from HANDOFF.md' }, true) }];
      break;
    case 'scope': {
      const problems = p.problems || [];
      const values = problems.length && problems.every(x => /^execution\./.test(x));
      const paths = problems.some(x => /allowedPaths|forbiddenPaths/.test(x));
      why = values ? 'each problem is an execution value with one accepted value it names.'
        : paths ? 'the problem is in the lane\'s paths.' : 'the problem needs a person to edit the SCOPE.json block.';
      options = [
        { key: 'fix', recommended: Boolean(values), effect: 'rewrites the values to accepted ones and comments each change', node: run('fix-scope', {
          label: 'Fix issue', progress: `fixing ${p.id}`,
          confirm: () => `Fix the SCOPE.json of ${p.id} (#${p.issue})? fleet fix-scope rewrites each value the fleet does not accept to the one it names, such as single-worker to solo, writes the issue and comments each change. A problem it cannot settle is left and named.`,
        }, { issue: p.issue }, values) },
        { key: 'lane', recommended: paths && !values, effect: 'change the allowed or forbidden paths', node: editLane(paths && !values) },
        link('issue', gh(fleet.repo, `/issues/${p.issue}`), 'Open issue', !values && !paths, 'edit the block by hand'),
      ];
      break;
    }
    case 'outside-dep':
      why = 'no package of this epic builds that branch; its PR has to merge first.';
      options = (item.branches || []).map(b => link(b, gh(repo, `/pulls?q=${encodeURIComponent(`is:pr head:${b}`)}`), `Open PR on ${b}`, true, 'merge or finish it'));
      break;
    case 'latched':
      why = item.othersOpen ? 'do this fleet\'s other steps first; resumed now, the next cycles stop it again.' : 'nothing else is open; clear the latch so cycles run again.';
      options = [{ key: 'resume', recommended: !item.othersOpen, effect: 'clears the stop latch, with your reason recorded', node: run('resume', undefined, undefined, !item.othersOpen) }];
      break;
    case 'streak':
      why = 'see what the next cycle would do before it latches.';
      options = [{ key: 'dry', recommended: true, effect: 'reports what a cycle would do; changes nothing', node: run('dry-run', undefined, undefined, true) }];
      break;
    case 'alarm':
      why = 'the Alarms view says what the alarm means and what clears it.';
      options = [{ key: 'alarms', recommended: true, effect: 'the alarm with its meaning and fix', node: onView && <Button key="alarms" size="small" variant="contained" onClick={() => onView('alarms')}>Open in Alarms</Button> }];
      break;
    default:
  }
  return <Options label={`options for ${item.title}`} options={options} why={why} />;
}

function AttentionItem({ item, showFleet, fleet, onDone, onView }) {
  return (
    <Card component="li" variant="outlined" aria-label={`${KIND_LABEL[item.kind]}: ${item.title}`} sx={{ listStyle: 'none' }}>
      <CardContent sx={{ '&:last-child': { pb: 2 } }}>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5, flexWrap: 'wrap' }}>
          {item.step && <Chip size="small" variant={item.step === 1 ? 'filled' : 'outlined'} color="primary" label={item.step === 1 ? 'Step 1: do this first' : `Step ${item.step}`} />}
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
      {!entry.fleet.peer && live.coordinators.length > 0 && (
        <Typography variant="body2">
          {`${live.coordinators.length} ${live.coordinators.length === 1 ? 'coordinator' : 'coordinators'} running: ${live.coordinators.map(c => `${c.id} #${c.issue} on ${c.branch}${c.onBranch ? ' (the package branch)' : ''}, started ${ago(c.startedAt, now)}`).join('; ')}`}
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
    // The read right after an action goes past the server's cache, so what the
    // action changed shows at once.
    let fresh = again > 0;
    const read = () => Promise.all(fleets.map(f => readFleet(f, first ? known[f.id] : null, fresh))).then(entries => {
      if (!live) return;
      setState({ status: 'ok', entries });
      setNow(Date.now());
    });
    read();
    first = false;
    fresh = false;
    const t = setInterval(read, REFRESH_MS);
    return () => { live = false; clearInterval(t); };
    // fleets is read through ids: a new array of the same fleets is no change.
  }, [ids, again]);

  const heading = <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Now</Typography>;
  if (state.status === 'loading') return <Box>{heading}<Loading label="loading now" variant="rows" rows={4} /></Box>;
  const showFleet = fleets.length > 1;
  const planned = planItems(state.entries.flatMap(e => {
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
  const items = planned.filter(i => i.kind !== 'waiting' && i.kind !== 'in-progress');
  const inProgress = planned.filter(i => i.kind === 'in-progress');
  const waiting = planned.filter(i => i.kind === 'waiting');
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
      {inProgress.length > 0 && (
        <>
          <Typography variant="h6" component="h3" sx={{ mb: 1 }}>{`In progress (${inProgress.length})`}</Typography>
          <Stack component="ul" aria-label="in progress" spacing={1} sx={{ p: 0, m: 0, mb: 3 }}>
            {inProgress.map(i => <AttentionItem key={i.key} item={i} showFleet={showFleet} fleet={fleets.find(f => f.id === i.fleetId)} onDone={() => setAgain(n => n + 1)} onView={onView} />)}
          </Stack>
        </>
      )}
      {waiting.length > 0 && (
        <>
          <Typography variant="h6" component="h3" sx={{ mb: 1 }}>{`Waiting on other work (${waiting.length})`}</Typography>
          <Stack component="ul" aria-label="waiting on other work" spacing={1} sx={{ p: 0, m: 0, mb: 3 }}>
            {waiting.map(i => <AttentionItem key={i.key} item={i} showFleet={showFleet} />)}
          </Stack>
        </>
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
