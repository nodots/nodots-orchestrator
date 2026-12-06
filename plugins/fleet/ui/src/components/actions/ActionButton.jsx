import { useId, useState } from 'react';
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

// The three actions the UI runs (U2.1b), each through its U2.1 route.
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
};

// The route refuses a reason over this many characters.
export const MAX_REASON = 500;

// A button that confirms, runs one action on one fleet, shows progress, then
// the result or the error. Resume asks for a reason and cannot be sent without
// one. The dialog cannot be closed while the action runs. onDone() is called
// once a run has a result, so the caller can read the fleet again.
// spec, for an action of one package: { label, progress, confirm(fleetId),
// reason?: { label, helper, prefix, optional?, initial? }, editor? } in place of
// ACTION_TEXT[action]; a reason is then asked for and sent as prefix + text
// (an optional one only when given). editor: { initial, render(value, set),
// ready(value), body(value) } puts a form in the dialog and merges its fields
// into the body. body: the other fields the route takes, such as { issue }.
export default function ActionButton({ fleetId, action, disabled, onDone, buttonProps, spec, body }) {
  const text = spec || ACTION_TEXT[action];
  const reasonSpec = spec ? spec.reason : action === 'resume' ? { label: 'Reason', helper: 'What you concluded from the last reports. Required; it is recorded.', prefix: '' } : null;
  const needsReason = Boolean(reasonSpec);
  const editor = spec && spec.editor;
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState({ status: 'confirm' });
  const [reason, setReason] = useState('');
  const [value, setValue] = useState(editor ? editor.initial : null);

  const reasonGiven = needsReason && reason.trim() !== '';
  const ready = (!needsReason || reasonSpec.optional || reasonGiven) && (!editor || editor.ready(value));

  const start = () => {
    setPhase({ status: 'confirm' });
    setReason((reasonSpec && reasonSpec.initial) || '');
    if (editor) setValue(editor.initial);
    setOpen(true);
  };
  const close = () => { if (phase.status !== 'running') setOpen(false); };
  const confirm = e => {
    e.preventDefault();
    if (phase.status !== 'confirm' || !ready) return;
    setPhase({ status: 'running' });
    runAction(fleetId, action, { ...(body || {}), ...(editor ? editor.body(value) : {}), ...(reasonGiven ? { reason: `${reasonSpec.prefix || ''}${reason}` } : {}) }).then(
      result => {
        setPhase({ status: 'done', result });
        if (onDone) onDone(result);
      },
      error => setPhase({ status: 'error', error }),
    );
  };

  let content;
  let actions;
  if (phase.status === 'confirm') {
    content = (
      <>
        <DialogContentText>{text.confirm(fleetId)}</DialogContentText>
        {editor && editor.render(value, setValue)}
        {needsReason && (
          <TextField
            autoFocus={!editor}
            required={!reasonSpec.optional}
            fullWidth
            multiline
            minRows={2}
            margin="normal"
            label={reasonSpec.label}
            helperText={reasonSpec.helper}
            value={reason}
            onChange={e => setReason(e.target.value)}
            inputProps={{ maxLength: MAX_REASON - (reasonSpec.prefix || '').length }}
          />
        )}
      </>
    );
    actions = (
      <>
        <Button onClick={close}>Cancel</Button>
        <Button type="submit" variant="contained" disabled={!ready}>{text.label}</Button>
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
