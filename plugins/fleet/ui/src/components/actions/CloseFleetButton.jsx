import { useId, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { runAction } from '../../api.js';
import ActionResult from './ActionResult.jsx';
import { MAX_REASON } from './ActionButton.jsx';

// Close or reopen one fleet: fleet close and fleet reopen (issue 354).
//
// Close: opening the dialog runs the close-check action, a dry close with
// --force, whose report splits what stands in the way: refusals hold even with
// force (a live worker or reviewer), overridden is what force overrides (an
// unmerged package, an open PR). With refusals, nothing can be sent. With
// overridden, Close needs Force ticked and a reason. With neither, the reason
// is optional. Reopen asks for a reason.
//
// onDone() is called once a run has a result, so the caller can read the
// fleets again.

function List({ items }) {
  return (
    <ul style={{ marginTop: 4 }}>
      {items.map(t => <li key={t}><Typography variant="body2">{t}</Typography></li>)}
    </ul>
  );
}

export default function CloseFleetButton({ fleet, onDone, buttonProps }) {
  const reopen = fleet.closed === true;
  const label = reopen ? 'Reopen fleet' : 'Close fleet';
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState({ status: 'idle' });
  const [reason, setReason] = useState('');
  const [force, setForce] = useState(false);

  const start = () => {
    setReason('');
    setForce(false);
    setOpen(true);
    if (reopen) { setPhase({ status: 'confirm', refusals: [], overridden: [] }); return; }
    setPhase({ status: 'checking' });
    runAction(fleet.id, 'close-check').then(
      r => {
        const report = r && r.report && typeof r.report === 'object' ? r.report : null;
        if (!report) { setPhase({ status: 'error', error: new Error(`the close check gave no report (exit ${r ? r.exit : 'unknown'}): ${(r && r.stderrTail) || ''}`.trim()) }); return; }
        if (report.closed) { setPhase({ status: 'done', result: r }); return; }
        setPhase({ status: 'confirm', refusals: report.refusals || [], overridden: report.overridden || [] });
      },
      error => setPhase({ status: 'error', error }),
    );
  };
  const close = () => { if (!['checking', 'running'].includes(phase.status)) setOpen(false); };

  const blocked = phase.status === 'confirm' && phase.refusals.length > 0;
  const needsForce = phase.status === 'confirm' && phase.overridden.length > 0;
  const needsReason = reopen || needsForce;
  const ready = phase.status === 'confirm' && !blocked && (!needsForce || force) && (!needsReason || reason.trim() !== '');

  const confirm = e => {
    e.preventDefault();
    if (!ready) return;
    const body = reopen ? { reason } : { ...(needsForce ? { force: true } : {}), ...(reason.trim() ? { reason } : {}) };
    setPhase({ status: 'running' });
    runAction(fleet.id, reopen ? 'reopen' : 'close', body).then(
      result => {
        setPhase({ status: 'done', result });
        if (onDone) onDone(result);
      },
      error => setPhase({ status: 'error', error }),
    );
  };

  let content;
  let actions = null;
  if (phase.status === 'checking' || phase.status === 'running') {
    content = (
      <Stack direction="row" spacing={2} alignItems="center">
        <CircularProgress aria-label={phase.status === 'checking' ? 'checking the fleet' : `running ${reopen ? 'reopen' : 'close'}`} size={28} />
        <Typography variant="body2">{phase.status === 'checking' ? `Checking fleet ${fleet.id}…` : `Running on fleet ${fleet.id}…`}</Typography>
      </Stack>
    );
  } else if (phase.status === 'confirm') {
    content = (
      <>
        <DialogContentText>
          {reopen
            ? `Reopen fleet ${fleet.id}? Its epic ${fleet.repo} #${fleet.epic} is reopened and commented, and the cycle runs again. Restart its daemon after.`
            : `Close fleet ${fleet.id}? The final sync runs, its epic ${fleet.repo} #${fleet.epic} is commented and closed, and the cycle refuses it until a reopen.`}
        </DialogContentText>
        {blocked && (
          <Alert severity="error" sx={{ mt: 2 }}>
            Cannot close while these run; stop them first:
            <List items={phase.refusals} />
          </Alert>
        )}
        {!blocked && needsForce && (
          <Alert severity="warning" sx={{ mt: 2 }}>
            Not finished:
            <List items={phase.overridden} />
            <FormControlLabel
              control={<Checkbox checked={force} onChange={e => setForce(e.target.checked)} />}
              label="Force: close anyway, and record these with the reason"
            />
          </Alert>
        )}
        {!blocked && (
          <TextField
            autoFocus
            fullWidth
            multiline
            minRows={2}
            margin="normal"
            label="Reason"
            required={needsReason}
            helperText={needsReason ? 'Required; it is recorded on the epic.' : 'Optional; it is recorded on the epic.'}
            value={reason}
            onChange={e => setReason(e.target.value)}
            inputProps={{ maxLength: MAX_REASON }}
          />
        )}
      </>
    );
    actions = (
      <>
        <Button onClick={close}>Cancel</Button>
        {!blocked && <Button type="submit" variant="contained" color={reopen ? 'primary' : 'error'} disabled={!ready}>{label}</Button>}
      </>
    );
  } else if (phase.status === 'done' || phase.status === 'error') {
    content = phase.status === 'done'
      ? <ActionResult result={phase.result} />
      : <Alert severity="error">{phase.error.message}</Alert>;
    actions = <Button onClick={close} variant="contained">Close</Button>;
  }

  return (
    <>
      <Button {...buttonProps} onClick={start}>{label}</Button>
      <Dialog open={open} onClose={close} aria-labelledby={titleId} fullWidth maxWidth="sm" PaperProps={{ component: 'form', onSubmit: confirm, noValidate: true }}>
        <DialogTitle id={titleId}>{label}</DialogTitle>
        <DialogContent>{content}</DialogContent>
        {actions && <DialogActions>{actions}</DialogActions>}
      </Dialog>
    </>
  );
}
