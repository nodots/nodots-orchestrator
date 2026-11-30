import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import Paper from '@mui/material/Paper';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { get } from '../api.js';

// The Config view: what the fleet is configured to do, from
// GET /api/fleets/:id/config ({ file, raw, loaded }), and whether `fleet doctor`
// passes, from GET /api/fleets/:id/doctor. Read-only: every field is disabled
// until U2.4 makes the form editable.

// Each top-level key of the loaded config in one section. A key no section
// names is shown under Other, so every key is shown.
const SECTIONS = [
  ['Program', ['repo', 'epic', 'protectedBranches']],
  ['Coordinators', ['coordinators']],
  ['Targets', ['targets']],
  ['Workers', ['workers', 'workerIds', 'ownedIds', 'wipCap']],
  ['Models and sessions', ['models', 'permissionMode', 'permissionPrompts', 'maxBudgetUsd', 'sessionTimeoutMinutes', 'killGraceSeconds', 'externalStartTimeoutMinutes', 'isolateWorkers']],
  ['Escalation', ['maxEscalations', 'noMovementLimit', 'maxCycleMinutes']],
  ['Review', ['reviewers', 'approvalEnforcement', 'readyForReview', 'ciMaxAgeDays']],
  ['Paths', ['worktreesDir', 'stateDir', 'pluginRoot', 'skillRoot', 'scriptsDir', 'contractPath', 'bins']],
];

const isMap = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// leaves(value) -> [[path, value]]: one entry per scalar, by its path
// (targets[0].repo, models.default). An empty list or map is a leaf.
export function leaves(value, prefix = '') {
  if (Array.isArray(value) && value.length) return value.flatMap((v, i) => leaves(v, `${prefix}[${i}]`));
  if (isMap(value) && Object.keys(value).length) return Object.keys(value).flatMap(k => leaves(value[k], prefix ? `${prefix}.${k}` : k));
  return [[prefix, value]];
}

const text = v => (typeof v === 'string' ? v : JSON.stringify(v));

// The value at a leaf path in another object, or { absent: true }.
function at(obj, path) {
  let cur = obj;
  for (const part of path.match(/[^.[\]]+/g)) {
    if (cur === null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, part)) return { absent: true };
    cur = cur[part];
  }
  return { value: cur };
}

// A field says what the file has at its path when that is not the loaded
// value: absent (a default or a derived key), or written otherwise (a relative path).
function Field({ path, value, raw }) {
  const r = at(raw, path);
  let helper = null;
  if (r.absent) helper = 'not in the file';
  else if (JSON.stringify(r.value) !== JSON.stringify(value)) helper = `in the file: ${text(r.value)}`;
  return (
    <TextField
      disabled
      size="small"
      fullWidth
      id={`config-${path}`}
      label={path}
      value={text(value) ?? ''}
      helperText={helper}
    />
  );
}

function Section({ title, keys, loaded, raw, children }) {
  const fields = keys.flatMap(k => (k in loaded ? leaves(loaded[k], k) : []));
  return (
    <Box component="section" aria-label={title} sx={{ mb: 3 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>{title}</Typography>
      {children}
      {fields.length > 0 && (
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 2 }}>
          {fields.map(([path, value]) => <Field key={path} path={path} value={value} raw={raw} />)}
        </Box>
      )}
    </Box>
  );
}

function ConfigForm({ config }) {
  const { raw, loaded } = config;
  const named = new Set(SECTIONS.flatMap(([, keys]) => keys));
  const other = Object.keys(loaded).filter(k => !named.has(k));
  const noCoordinators = !Array.isArray(loaded.coordinators) || loaded.coordinators.length === 0;
  return (
    <Box component="form" aria-label="Config" onSubmit={e => e.preventDefault()}>
      {SECTIONS.map(([title, keys]) => (
        <Section key={title} title={title} keys={keys} loaded={loaded} raw={raw}>
          {title === 'Coordinators' && noCoordinators && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              coordinators is not set: fleet trusts agent-ready, cell:* and worker:* from any account, and fleet doctor warns. Name the coordinators&apos; GitHub logins to turn the label provenance check on.
            </Alert>
          )}
        </Section>
      ))}
      {other.length > 0 && <Section title="Other" keys={other} loaded={loaded} raw={raw} />}
    </Box>
  );
}

function JsonBlock({ label, value }) {
  return (
    <Box sx={{ mb: 3 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>{label}</Typography>
      <Paper variant="outlined" component="pre" aria-label={`${label} JSON`} sx={{ p: 2, m: 0, overflowX: 'auto', fontSize: 13 }}>
        {JSON.stringify(value, null, 2)}
      </Paper>
    </Box>
  );
}

const LEVEL_COLOR = { ok: 'success', warn: 'warning', fail: 'error' };

function Verdict({ result }) {
  if (result.timedOut) return <Alert severity="error">doctor did not finish in time and was stopped</Alert>;
  if (result.passed) return <Alert severity="success">doctor passed</Alert>;
  const how = result.exitCode === null ? `signal ${result.signal}` : `exit ${result.exitCode}`;
  return <Alert severity="error">{`doctor failed (${how})`}</Alert>;
}

function DoctorPanel({ state }) {
  let body;
  if (state.status === 'loading') body = <CircularProgress size={24} aria-label="doctor running" />;
  else if (state.status === 'error') body = <Alert severity="error">{state.error.message}</Alert>;
  else {
    const r = state.result;
    body = (
      <>
        <Verdict result={r} />
        <Typography variant="caption" color="text.secondary">{`run at ${r.startedAt}`}</Typography>
        <List dense>
          {r.lines.map((l, i) => (
            <ListItem key={i} disableGutters sx={{ gap: 1, alignItems: 'flex-start' }}>
              <Chip size="small" label={l.level} color={LEVEL_COLOR[l.level] || 'default'} variant={LEVEL_COLOR[l.level] ? 'filled' : 'outlined'} sx={{ minWidth: 64 }} />
              <Typography variant="body2" component="span" sx={{ fontFamily: 'monospace', wordBreak: 'break-word' }}>{l.text}</Typography>
            </ListItem>
          ))}
        </List>
      </>
    );
  }
  return (
    <Box component="section" aria-label="Doctor" sx={{ mb: 3 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>fleet doctor</Typography>
      {body}
    </Box>
  );
}

// state of one GET: { status: 'loading' | 'ok' | 'error', result, error }.
function useGet(path) {
  const [state, setState] = useState({ status: 'loading' });
  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    get(path).then(
      result => { if (live) setState({ status: 'ok', result }); },
      error => { if (live) setState({ status: 'error', error }); },
    );
    return () => { live = false; };
  }, [path]);
  return state;
}

export default function Config({ fleet }) {
  const base = `/api/fleets/${encodeURIComponent(fleet.id)}`;
  const config = useGet(`${base}/config`);
  const doctor = useGet(`${base}/doctor`);
  const [tab, setTab] = useState('form');

  let body;
  if (config.status === 'loading') body = <CircularProgress aria-label="config loading" />;
  else if (config.status === 'error') body = <Alert severity="error">{config.error.message}</Alert>;
  else {
    body = (
      <>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{config.result.file}</Typography>
        <Tabs value={tab} onChange={(e, v) => setTab(v)} sx={{ mb: 2 }}>
          <Tab label="Form" value="form" />
          <Tab label="JSON" value="json" />
        </Tabs>
        {tab === 'form'
          ? <ConfigForm config={config.result} />
          : (
            <>
              <JsonBlock label="File" value={config.result.raw} />
              <JsonBlock label="Loaded" value={config.result.loaded} />
            </>
          )}
      </>
    );
  }

  return (
    <Box>
      <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Config</Typography>
      <DoctorPanel state={doctor} />
      {body}
    </Box>
  );
}
