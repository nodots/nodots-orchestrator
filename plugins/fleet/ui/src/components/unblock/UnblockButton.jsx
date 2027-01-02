import { useEffect, useState } from 'react';
import Badge from '@mui/material/Badge';
import Button from '@mui/material/Button';
import Tooltip from '@mui/material/Tooltip';
import { getUnblock } from '../../api.js';
import UnblockWizard from './UnblockWizard.jsx';

// The header's Unblock entry (UW): shown on a fleet with at least one blocked
// item, with their count, and opening the wizard over them. A list that cannot
// be read is a disabled entry naming the error, never "nothing blocked".
// The list is read again when reload changes; onClosed() is called when the
// wizard closes, so the caller can read the fleet again. lock is the cycle
// lock the caller polls (the packages answer's), passed to the wizard.
export default function UnblockButton({ fleet, reload, lock, onClosed, buttonProps }) {
  const [state, setState] = useState({ status: 'loading' });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    getUnblock(fleet.id).then(
      data => { if (live) setState({ status: 'ok', data }); },
      error => { if (live) setState({ status: 'error', error }); },
    );
    return () => { live = false; };
  }, [fleet.id, reload]);

  if (state.status === 'loading') return null;
  if (state.status === 'error') {
    const label = `Unblock: ${state.error.message}`;
    return (
      <Tooltip title={state.error.message}>
        <span><Button {...buttonProps} disabled aria-label={label}>Unblock</Button></span>
      </Tooltip>
    );
  }
  const n = state.data.items.length;
  if (!n) return null;
  return (
    <>
      <Badge badgeContent={n} color="error" overlap="rectangular">
        <Button {...buttonProps} aria-label={`Unblock (${n} blocked)`} onClick={() => setOpen(true)}>Unblock</Button>
      </Badge>
      {open && (
        <UnblockWizard
          open
          fleetId={fleet.id}
          fleet={fleet}
          data={state.data}
          lock={lock}
          onClose={() => { setOpen(false); if (onClosed) onClosed(); }}
        />
      )}
    </>
  );
}
