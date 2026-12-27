import { useCallback, useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import Paper from '@mui/material/Paper';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { get, send } from '../api.js';
import { COLOR_NAMES, colorHex } from '../palette.js';
import { PeerNote, fleetLabel } from '../components/FleetGroup.jsx';
import Loading from '../components/Loading.jsx';

// The Config view: what the fleet is configured to do, from
// GET /api/fleets/:id/config ({ file, raw, loaded }), and whether `fleet doctor`
// passes, from GET /api/fleets/:id/doctor. Read-only until Edit (U2.4): then the
// form and the JSON tab edit a draft of the file's own JSON (raw), and Save & run
// doctor sends it as PUT /api/fleets/:id/config, which validates it, backs the
// file up, writes it and answers doctor's run on it. Discard drops the draft.
// A key the file lacks shows its default; editing it adds it to the file. Keys
// derived from others, and bins and pluginRoot (the server refuses a change to
// them), stay read-only.

// Each top-level key of the loaded config in one section. A key no section
// names is shown under Other, so every key is shown.
const SECTIONS = [
  ['Program', ['repo', 'epic', 'color', 'protectedBranches']],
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

// Keys loadConfig computes from others, and keys that name the code fleet runs.
const DERIVED = new Set(['workerIds', 'ownedIds', 'skillRoot', 'scriptsDir', 'contractPath']);
const LOCKED = new Set(['bins', 'pluginRoot']);

const topKey = path => path.match(/^[^.[]+/)[0];

// setAt(obj, path, value) -> a copy of obj with value at the leaf path, the
// lists and maps on the way made as the path's next part asks.
export function setAt(obj, path, value) {
  const parts = path.match(/[^.[\]]+/g);
  const out = structuredClone(obj);
  let cur = out;
  parts.forEach((part, i) => {
    if (i === parts.length - 1) { cur[part] = value; return; }
    if (cur[part] === null || typeof cur[part] !== 'object') cur[part] = /^\d+$/.test(parts[i + 1]) ? [] : {};
    cur = cur[part];
  });
  return out;
}

// The value a field's text stands for: text where the value it replaces is a
// string; else the text as JSON (a number, a boolean, a list), or the text
// itself when it is not JSON, for the server's validator to name.
export function parseField(t, was) {
  if (typeof was === 'string') return t;
  try { return JSON.parse(t); } catch { return t; }
}

// A field says what the file has at its path when that is not the loaded
// value: absent (a default or a derived key), or written otherwise (a relative path).
// Editing, it holds the draft's value, else the loaded one.
function Field({ path, value, raw, edit }) {
  if (edit) {
    const d = at(edit.draft, path);
    const shown = d.absent ? value : d.value;
    let helper = null;
    if (DERIVED.has(topKey(path))) helper = 'derived from other keys';
    else if (LOCKED.has(topKey(path))) helper = 'names the code fleet runs: edit the file by hand';
    else if (d.absent) helper = 'not in the file: the default';
    else if (JSON.stringify(d.value) !== JSON.stringify(value) && !at(edit.loaded, path).absent) helper = `loaded as: ${text(value)}`;
    return (
      <TextField
        disabled={DERIVED.has(topKey(path)) || LOCKED.has(topKey(path)) || edit.saving}
        size="small"
        fullWidth
        id={`config-${path}`}
        label={path}
        value={edit.texts[path] ?? text(shown) ?? ''}
        onChange={e => edit.change(path, e.target.value)}
        helperText={helper}
      />
    );
  }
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

// Editing, a key the file has is shown as the file has it (its relative paths,
// its own list of coordinators); a key it lacks, as loaded.
function Section({ title, keys, loaded, raw, edit, children }) {
  const fields = keys.filter(k => !SWATCH_KEYS.has(k)).flatMap(k => {
    if (edit && k in edit.draft) return leaves(edit.draft[k], k).map(([p]) => [p, at(loaded, p).value]);
    return k in loaded ? leaves(loaded[k], k) : [];
  });
  return (
    <Box component="section" aria-label={title} sx={{ mb: 3 }}>
      <Typography variant="h6" component="h3" sx={{ mb: 1 }}>{title}</Typography>
      {children}
      {fields.length > 0 && (
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 2 }}>
          {fields.map(([path, value]) => <Field key={path} path={path} value={value} raw={raw} edit={edit} />)}
        </Box>
      )}
    </Box>
  );
}

// Keys shown by their own control, not as text fields.
const SWATCH_KEYS = new Set(['color']);

// The fleet's color (G0.3): the ten palette names, each a swatch with its
// name. Read-only until Edit; then choosing one sets the draft's color, which
// Save & run doctor sends with the rest of the file.
function ColorField({ loaded, raw, edit }) {
  const mode = useTheme().palette.mode;
  const inDraft = edit ? at(edit.draft, 'color') : at(raw, 'color');
  const value = inDraft.absent ? loaded.color : inDraft.value;
  return (
    <Box sx={{ mb: 2 }}>
      <Typography variant="body2" color="text.secondary" id="config-color-label" sx={{ mb: 0.5 }}>color</Typography>
      <Box role="radiogroup" aria-labelledby="config-color-label" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {COLOR_NAMES.map(name => {
          const checked = value === name;
          return (
            <Box
              key={name}
              component="button"
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={name}
              disabled={!edit || edit.saving}
              onClick={() => edit && edit.setColor(name)}
              sx={{
                display: 'flex', alignItems: 'center', gap: 0.75, px: 1, py: 0.5,
                border: 2, borderRadius: 1, borderColor: checked ? 'text.primary' : 'divider',
                bgcolor: 'background.paper', color: 'text.primary', font: 'inherit', fontSize: 13,
                cursor: edit && !edit.saving ? 'pointer' : 'default',
              }}
            >
              <Box component="span" aria-hidden sx={{ width: 16, height: 16, borderRadius: '50%', bgcolor: colorHex(name, mode) }} />
              <span>{name}</span>
            </Box>
          );
        })}
      </Box>
      {inDraft.absent && <Typography variant="caption" color="text.secondary">not in the file: the default</Typography>}
    </Box>
  );
}

function AddCoordinator({ edit }) {
  const [login, setLogin] = useState('');
  const add = () => {
    if (!login.trim()) return;
    edit.addCoordinator(login.trim());
    setLogin('');
  };
  return (
    <Box sx={{ display: 'flex', gap: 1, mb: 2, alignItems: 'center' }}>
      <TextField
        size="small"
        id="config-new-coordinator"
        label="New coordinator"
        value={login}
        disabled={edit.saving}
        onChange={e => setLogin(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
      />
      <Button variant="outlined" onClick={add} disabled={edit.saving || !login.trim()}>Add coordinator</Button>
    </Box>
  );
}

function ConfigForm({ config, edit }) {
  const { raw, loaded } = config;
  const named = new Set(SECTIONS.flatMap(([, keys]) => keys));
  const other = Object.keys(loaded).filter(k => !named.has(k));
  const noCoordinators = !Array.isArray(loaded.coordinators) || loaded.coordinators.length === 0;
  return (
    <Box component="form" aria-label="Config" onSubmit={e => e.preventDefault()}>
      {SECTIONS.map(([title, keys]) => (
        <Section key={title} title={title} keys={keys} loaded={loaded} raw={raw} edit={edit}>
          {keys.includes('color') && <ColorField loaded={loaded} raw={raw} edit={edit} />}
          {title === 'Coordinators' && noCoordinators && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              coordinators is not set: fleet trusts agent-ready, cell:* and worker:* from any account, and fleet doctor warns. Name the coordinators&apos; GitHub logins to turn the label provenance check on.
            </Alert>
          )}
          {title === 'Coordinators' && edit && <AddCoordinator edit={edit} />}
        </Section>
      ))}
      {other.length > 0 && <Section title="Other" keys={other} loaded={loaded} raw={raw} edit={edit} />}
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
  if (state.status === 'loading') body = <Loading label="doctor running" rows={3} />;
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

// state of one GET: [{ status: 'loading' | 'ok' | 'error', result, error }, setState, reload].
function useGet(path) {
  const [state, setState] = useState({ status: 'loading' });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    get(path).then(
      result => { if (live) setState({ status: 'ok', result }); },
      error => { if (live) setState({ status: 'error', error }); },
    );
    return () => { live = false; };
  }, [path, version]);
  const reload = useCallback(() => setVersion(v => v + 1), []);
  return [state, setState, reload];
}

const parseJson = t => {
  try { return { value: JSON.parse(t) }; }
  catch (e) { return { error: `the JSON does not parse: ${e.message}` }; }
};

// A peer's config is on its own machine: what is known here is what --peer
// named (U3.2), shown read-only.
// A drop fleet's config is on the machine that uploads its snapshot: what is
// known here is what --drop named, and the snapshot's host and time.
function PeerConfig({ fleet }) {
  const rows = fleet.drop ? [
    ['Repo', fleet.repo],
    ['Epic', `#${fleet.epic}`],
    ['Host', fleet.host],
    ['Snapshot at', fleet.at],
    ['--drop', fleet.dir],
  ] : [
    ['Repo', fleet.repo],
    ['Epic', `#${fleet.epic}`],
    ['Account', fleet.account || '(gh\'s own login)'],
    ['Coordinators', fleet.coordinators ? fleet.coordinators.join(', ') : '(the account\'s own login)'],
    ['--peer', fleet.file.replace(/^peer:/, '')],
  ];
  return (
    <Box component="section" aria-label={`config ${fleet.id}`}>
      {fleet.drop
        ? <PeerNote drop />
        : <PeerNote>{`${fleet.id} is a peer, read-only from GitHub: its config is on its own machine, and is not edited here.`}</PeerNote>}
      <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', columnGap: 2, rowGap: 0.5, m: 0 }}>
        {rows.map(([k, v]) => [
          <Typography key={`${k}-k`} component="dt" variant="body2" color="text.secondary">{k}</Typography>,
          <Typography key={`${k}-v`} component="dd" variant="body2" sx={{ m: 0, fontFamily: 'monospace' }}>{v}</Typography>,
        ])}
      </Box>
    </Box>
  );
}

// One fleet's config. With all (the shell's "All fleets" entries), a picker
// switches between the fleets; a peer's is read-only.
export default function Config({ fleet, all }) {
  const fleets = all ? all.map(e => e.fleet) : [fleet];
  const [shownId, setShownId] = useState(fleets[0].id);
  const shown = fleets.find(f => f.id === shownId) || fleets[0];
  const picker = all && (
    <TextField
      select
      size="small"
      id="config-fleet"
      label="Config of"
      value={shown.id}
      onChange={e => setShownId(e.target.value)}
      SelectProps={{ native: true }}
      sx={{ mb: 2, minWidth: 240 }}
    >
      {fleets.map(f => <option key={f.id} value={f.id}>{fleetLabel(f)}</option>)}
    </TextField>
  );
  if (!shown.peer) return <FleetConfig key={shown.id} fleet={shown} picker={picker} />;
  return (
    <Box>
      <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Config</Typography>
      {picker}
      <PeerConfig fleet={shown} />
    </Box>
  );
}
Config.allFleets = true;

function FleetConfig({ fleet, picker }) {
  const base = `/api/fleets/${encodeURIComponent(fleet.id)}`;
  const [config, , reloadConfig] = useGet(`${base}/config`);
  const [doctor, setDoctor] = useGet(`${base}/doctor`);
  const [tab, setTab] = useState('form');
  // Editing: draft is the file's JSON as changed, texts each form field's text
  // as typed, jsonText the JSON tab's text. draft is null when not editing.
  const [draft, setDraft] = useState(null);
  const [texts, setTexts] = useState({});
  const [jsonText, setJsonText] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(null);

  const editing = draft !== null && config.status === 'ok';

  function startEdit() {
    setDraft(structuredClone(config.result.raw));
    setTexts({});
    setJsonText(JSON.stringify(config.result.raw, null, 2));
    setNotice(null);
  }

  function discard() {
    setDraft(null);
    setTexts({});
    setNotice(null);
  }

  function changeTab(v) {
    if (editing && v === 'json') setJsonText(JSON.stringify(draft, null, 2));
    if (editing && tab === 'json' && v === 'form') {
      const p = parseJson(jsonText);
      if (p.error) { setNotice({ severity: 'error', text: p.error }); return; }
      if (p.value === null || typeof p.value !== 'object' || Array.isArray(p.value)) {
        setNotice({ severity: 'error', text: 'the JSON must be an object, as the file is' });
        return;
      }
      setDraft(p.value);
      setTexts({});
      setNotice(null);
    }
    setTab(v);
  }

  async function save() {
    let body = draft;
    if (tab === 'json') {
      const p = parseJson(jsonText);
      if (p.error) { setNotice({ severity: 'error', text: p.error }); return; }
      body = p.value;
    }
    setSaving(true);
    setNotice(null);
    try {
      const r = await send('PUT', `${base}/config`, body);
      if (r.doctor) setDoctor({ status: 'ok', result: r.doctor });
      else setDoctor({ status: 'error', error: new Error(`saved, but doctor did not run: ${r.doctorError}`) });
      setNotice({ severity: 'success', text: `saved; the old file is at ${r.backup}` });
      setDraft(null);
      setTexts({});
      if (tab === 'json') setTab('form');
      reloadConfig();
    } catch (e) {
      setNotice({ severity: 'error', text: e.message });
    } finally {
      setSaving(false);
    }
  }

  let body;
  if (config.status === 'loading') body = <Loading label="config loading" variant="block" />;
  else if (config.status === 'error') body = <Alert severity="error">{config.error.message}</Alert>;
  else {
    const { raw, loaded } = config.result;
    // A field's text stands for a value of the type the file (else the default) has there.
    const edit = editing && {
      draft, texts, loaded, saving,
      change(path, t) {
        const r = at(raw, path);
        const l = at(loaded, path);
        const was = !r.absent ? r.value : !l.absent ? l.value : '';
        setTexts(cur => ({ ...cur, [path]: t }));
        setDraft(cur => setAt(cur, path, parseField(t, was)));
      },
      setColor(name) {
        setDraft(cur => ({ ...cur, color: name }));
      },
      addCoordinator(login) {
        setDraft(cur => ({ ...cur, coordinators: [...(Array.isArray(cur.coordinators) ? cur.coordinators : []), login] }));
      },
    };
    body = (
      <>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{config.result.file}</Typography>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, flexWrap: 'wrap' }}>
          <Tabs value={tab} onChange={(e, v) => changeTab(v)} sx={{ flexGrow: 1 }}>
            <Tab label="Form" value="form" />
            <Tab label="JSON" value="json" />
          </Tabs>
          {editing
            ? (
              <>
                <Button variant="outlined" onClick={discard} disabled={saving}>Discard</Button>
                <Button variant="contained" onClick={save} disabled={saving}>Save &amp; run doctor</Button>
              </>
            )
            : <Button variant="outlined" onClick={startEdit}>Edit</Button>}
        </Box>
        {tab === 'form'
          ? <ConfigForm config={config.result} edit={edit} />
          : (
            <>
              {editing
                ? (
                  <TextField
                    id="config-file-json"
                    label="File JSON"
                    multiline
                    fullWidth
                    minRows={12}
                    value={jsonText}
                    disabled={saving}
                    onChange={e => setJsonText(e.target.value)}
                    sx={{ mb: 3 }}
                    InputProps={{ sx: { fontFamily: 'monospace', fontSize: 13 } }}
                  />
                )
                : <JsonBlock label="File" value={raw} />}
              <JsonBlock label="Loaded" value={loaded} />
            </>
          )}
      </>
    );
  }

  return (
    <Box>
      <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Config</Typography>
      {picker}
      <DoctorPanel state={doctor} />
      {saving && <Loading label="saving" variant="line" sx={{ mb: 2 }} />}
      {notice && <Alert severity={notice.severity} sx={{ mb: 2 }}>{notice.text}</Alert>}
      {body}
    </Box>
  );
}
