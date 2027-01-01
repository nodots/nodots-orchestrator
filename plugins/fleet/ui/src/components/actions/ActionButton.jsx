import { useEffect, useId, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { runAction } from '../../api.js';
import ActionResult from './ActionResult.jsx';
import Loading from '../Loading.jsx';

// The actions the UI runs: the three of U2.1b, each through its U2.1 route, and
// the three PR actions of the Now view (A1.3: A1.1's merge and rerun-checks,
// A1.2's send-back), which act on one package's PR at the head the operator saw.
// `ctx` is { subject, head } for those: the PR as `repo#number` and its head.
export const ACTION_TEXT = {
  'dry-run': {
    label: 'Dry run',
    progress: 'running dry run',
    confirm: fleet => `Run fleet cycle --json on fleet ${fleet}? A dry run reports what a cycle would do and changes nothing.`,
  },
  cycle: {
    label: 'Run cycle',
    progress: 'running cycle',
    confirm: fleet => `Run fleet cycle --apply on fleet ${fleet}? A cycle writes labels, launches workers, reviews and merges.`,
  },
  resume: {
    label: 'Resume',
    progress: 'running resume',
    confirm: fleet => `Run fleet resume on fleet ${fleet}? It clears the stop latch, and the reason is recorded.`,
  },
  merge: {
    label: 'Merge',
    progress: 'merging',
    confirm: (fleet, ctx) => `Merge ${ctx.subject} on fleet ${fleet}? It runs gh pr merge --merge, and only while the head is still ${ctx.head.slice(0, 7)}; if the head moved, nothing is merged.`,
  },
  'rerun-checks': {
    label: 'Rerun failed checks',
    progress: 'rerunning failed checks',
    confirm: (fleet, ctx) => `Rerun the failed checks of ${ctx.subject} on fleet ${fleet}? Use it for a check that failed by chance: it runs gh run rerun --failed for each failed run of head ${ctx.head.slice(0, 7)}.`,
  },
  'send-back': {
    label: 'Send back to worker',
    submit: 'Send back',
    progress: 'sending back',
    confirm: (fleet, ctx) => `Comment on ${ctx.subject} with your note and a REWORK marker, on fleet ${fleet}? The worker goes back to it at the next cycle; this does not start one.`,
  },
};

// The body field each action adds to its request: resume a reason, send-back a
// note. Both are required of the operator.
const FIELD = {
  resume: { name: 'reason', label: 'Reason', help: 'What you concluded from the last reports. Required; it is recorded.' },
  'send-back': { name: 'note', label: 'Note', help: 'What the worker is to change. Required; it is posted on the PR.' },
};
export const PR_ACTIONS = ['merge', 'rerun-checks', 'send-back'];
// The route refuses a note over this many characters (src/ui/routes/send-back.js).
export const MAX_NOTE = 2000;

// The route refuses a reason over this many characters.
export const MAX_REASON = 500;

// Run cycle waits (A1.0b). A cycle that meets another one exits 79 (the lock,
// src/store.js), and the server answers a 409 while an action of the fleet runs
// (src/ui/actions.js runExclusive); neither wrote anything. The same request is
// sent again every CYCLE_WAIT_MS, for at most CYCLE_WAIT_MAX_MS, and the dialog
// says what it waits for, with the time and Cancel. Any other answer ends it.
// The dry run and the other actions are sent once.
export const CYCLE_WAIT_MS = 5 * 1000;
export const CYCLE_WAIT_MAX_MS = 15 * 60 * 1000;
const EXIT_LOCKED = 79;

// What a refused cycle waits for, or null when the answer is not a refusal.
export function cycleHolder({ result, error }) {
  if (error) {
    if (error.status !== 409) return null;
    const m = /: (\S+) is running \(started ([^)]+)\)/.exec(String(error.message));
    return m ? `${m[1]} (started ${m[2]})` : null;
  }
  if (!result || result.exit !== EXIT_LOCKED) return null;
  const m = /(cycle \S+ started \S+)/.exec(String(result.stderrTail || ''));
  return m ? m[1] : 'another cycle';
}

// When a cycle began, in milliseconds, from its holder text ("cycle <pid>@<host>
// started <ISO>", or the 409's "cycle (started <ISO>)"); null for any other
// holder, or a start that is not a date.
export function cycleStart(holder) {
  if (typeof holder !== 'string' || !/^cycle\b/.test(holder)) return null;
  const m = /\bstarted ([^\s)]+)/.exec(holder);
  const t = m ? Date.parse(m[1]) : NaN;
  return Number.isNaN(t) ? null : t;
}

// What Run cycle says, and does not send, when the cycle that holds the lock
// began after the last apply of the unblock wizard: it acts on the decisions.
export const actsOnDecisions = holder => `The running cycle acts on the decisions (${holder}, after your last apply). No second cycle is sent.`;

// Whether the holder is a cycle that began after decidedAt (ms); false when
// either time is not known, as before.
export function beganAfter(holder, decidedAt) {
  const start = cycleStart(holder);
  return typeof decidedAt === 'number' && start !== null && start > decidedAt;
}

function waitedText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function Waited({ since }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span>{` · waited ${waitedText(now - since)}`}</span>;
}

// A button that confirms, runs one action on one fleet, shows progress, then
// the result or the error. Resume asks for a reason and cannot be sent without
// one. The dialog cannot be closed while the action runs. onDone() is called
// once a run has a result, so the caller can read the fleet again.
//
// The PR actions (A1.3) also take issue and head, the package's issue number and
// the 40-character head the operator saw, subject (`repo#number`) for the
// dialog's text, and detail, a node shown in the dialog under it. Two more
// callbacks serve a list that reads again: onSettled({ result } | { error }) is
// called when the dialog is closed after a run ended, with its result or the
// error that refused it; onBusy(true) is called while the dialog is open and
// onBusy(false) when it closes, so the caller keeps the button under it.
export default function ActionButton({ fleetId, action, disabled, decidedAt, onDone, onSettled, onBusy, buttonProps, issue, head, subject, detail }) {
  const text = ACTION_TEXT[action];
  if (!text) throw new TypeError(`ActionButton: no action "${action}"`);
  const pr = PR_ACTIONS.includes(action);
  if (pr && (!Number.isSafeInteger(issue) || typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head) || typeof subject !== 'string')) {
    throw new TypeError(`ActionButton: ${action} needs issue, head (40 hexadecimal characters) and subject, got ${JSON.stringify({ issue, head, subject })}`);
  }
  // Run cycle: the end of the unblock wizard's last successful apply (ms), read
  // at each answer. A cycle that began after it acts on the decisions: no
  // second one is sent.
  const decidedRef = useRef(decidedAt);
  decidedRef.current = decidedAt;
  const field = FIELD[action] || null;
  const needsReason = field !== null;
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState({ status: 'confirm' });
  const [reason, setReason] = useState('');

  const ready = !needsReason || reason.trim() !== '';

  const start = () => {
    setPhase({ status: 'confirm' });
    setReason('');
    setOpen(true);
  };
  // The wait of a cycle: { timer, stopped }, null when none.
  const loopRef = useRef(null);
  const stop = () => {
    const loop = loopRef.current;
    if (!loop) return;
    loop.stopped = true;
    if (loop.timer !== null) clearTimeout(loop.timer);
    loopRef.current = null;
  };
  useEffect(() => stop, []);
  useEffect(() => {
    if (!open || !onBusy) return undefined;
    onBusy(true);
    return () => onBusy(false);
  }, [open]);
  const close = () => {
    if (phase.status === 'running' || phase.status === 'waiting') return;
    setOpen(false);
    if (onSettled && (phase.status === 'done' || phase.status === 'error')) {
      onSettled(phase.status === 'done' ? { result: phase.result } : { error: phase.error });
    }
  };
  // Cancel of a wait: the request last answered wrote nothing, and none is sent again.
  const cancelWait = () => {
    stop();
    setOpen(false);
    setPhase({ status: 'confirm' });
  };
  const confirm = e => {
    e.preventDefault();
    if (phase.status !== 'confirm' || !ready) return;
    setPhase({ status: 'running' });
    const waits = action === 'cycle';
    const loop = { timer: null, stopped: false };
    if (waits) { stop(); loopRef.current = loop; }
    const since = Date.now();
    const send = () => {
      loop.timer = null;
      const body = pr ? { issue, head } : {};
      if (needsReason) body[field.name] = reason;
      runAction(fleetId, action, body).then(result => ({ result }), error => ({ error })).then(answer => {
        const holder = waits ? cycleHolder(answer) : null;
        if (holder === null) {
          if (loopRef.current === loop) loopRef.current = null;
          if (answer.error) setPhase({ status: 'error', error: answer.error });
          else {
            setPhase({ status: 'done', result: answer.result });
            if (onDone) onDone(answer.result);
          }
          return;
        }
        if (loop.stopped) return;
        if (beganAfter(holder, decidedRef.current)) {
          loopRef.current = null;
          setPhase({ status: 'acts', holder });
          return;
        }
        if (Date.now() - since >= CYCLE_WAIT_MAX_MS) {
          loopRef.current = null;
          setPhase({ status: 'expired', holder });
          return;
        }
        setPhase({ status: 'waiting', holder, since });
        loop.timer = setTimeout(send, CYCLE_WAIT_MS);
      });
    };
    send();
  };

  let content;
  let actions;
  if (phase.status === 'confirm') {
    content = (
      <>
        <DialogContentText>{text.confirm(fleetId, { subject, head })}</DialogContentText>
        {detail}
        {needsReason && (
          <TextField
            autoFocus
            required
            fullWidth
            multiline
            minRows={2}
            margin="normal"
            label={field.label}
            helperText={field.help}
            value={reason}
            onChange={e => setReason(e.target.value)}
            inputProps={{ maxLength: action === 'send-back' ? MAX_NOTE : MAX_REASON }}
          />
        )}
      </>
    );
    actions = (
      <>
        <Button onClick={close}>Cancel</Button>
        <Button type="submit" variant="contained" disabled={!ready}>{text.submit || text.label}</Button>
      </>
    );
  } else if (phase.status === 'running') {
    content = (
      <>
        <Typography variant="body2">{`Running on fleet ${fleetId}…`}</Typography>
        <Loading label={text.progress} rows={3} sx={{ mt: 1 }} />
      </>
    );
    actions = null;
  } else if (phase.status === 'waiting') {
    content = (
      <Alert severity="info">
        {`Waiting for ${phase.holder} to end; ${text.label} runs when it does.`}
        <Waited since={phase.since} />
      </Alert>
    );
    actions = <Button onClick={cancelWait}>Cancel</Button>;
  } else if (phase.status === 'acts') {
    content = <Alert severity="info">{actsOnDecisions(phase.holder)}</Alert>;
    actions = <Button onClick={close} variant="contained">Close</Button>;
  } else if (phase.status === 'expired') {
    content = <Alert severity="warning">{`Not run: ${phase.holder} did not end in ${CYCLE_WAIT_MAX_MS / 60000} minutes; nothing was started.`}</Alert>;
    actions = <Button onClick={close} variant="contained">Close</Button>;
  } else {
    content = phase.status === 'done'
      ? <ActionResult result={phase.result} />
      : <Alert severity="error">{phase.error.message}</Alert>;
    actions = <Button onClick={close} variant="contained">Close</Button>;
  }

  return (
    <>
      <Button {...buttonProps} disabled={disabled} onClick={start}>{text.label}</Button>
      {/* The Paper is the form, so DialogContent stays the part that scrolls. */}
      <Dialog open={open} onClose={close} aria-labelledby={titleId} fullWidth maxWidth="sm" PaperProps={{ component: 'form', onSubmit: confirm, noValidate: true }}>
        <DialogTitle id={titleId}>{text.label}</DialogTitle>
        <DialogContent>{content}</DialogContent>
        {actions && <DialogActions>{actions}</DialogActions>}
      </Dialog>
    </>
  );
}
