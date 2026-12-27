import { useEffect, useId, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Link from '@mui/material/Link';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import { get, send } from '../api.js';
import { useUrlParams } from '../urlState.js';
import { PeerNote } from '../components/FleetGroup.jsx';
import Loading from '../components/Loading.jsx';

// The Trust page (G0.7): workspace trust for each of a fleet's targets, over
// G0.4's routes (src/ui/routes/trust.js). A launch into an untrusted clone is
// refused with a launch-trust alarm, and this page clears it without a
// terminal. It is a hidden view (views/index.js): the nav does not list it, and
// a launch-trust fix link opens it as #view=trust&fleet=<id>.
//
// GET /api/fleets/:id/trust answers { file, targets: [{ repo, localPath, key,
// trusted, error, packages }] }. Accept trust asks first, in a dialog that
// names the path, the file and the key it sets; confirm posts { key } to
// actions/trust, and the targets are read again.

const trustPath = id => `/api/fleets/${encodeURIComponent(id)}/trust`;

// The view's id in views/index.js and in the URL.
export const TRUST_VIEW = 'trust';

// trustHref(fleetId, params) -> the fragment that opens this page on that
// fleet: params (the URL's, from useUrlParams) with view and fleet set, so the
// nav rail and Show closed fleets stay as they are.
export function trustHref(fleetId, params = {}) {
  return `#${new URLSearchParams({ ...params, view: TRUST_VIEW, fleet: fleetId }).toString()}`;
}

// A launch-trust fix link: an anchor, so it opens in a new tab too; a plain
// click is a view change like the nav's, one history entry.
export function TrustFixLink({ fleetId, children, ...props }) {
  const [params, setParams] = useUrlParams();
  const open = e => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setParams({ view: TRUST_VIEW, fleet: fleetId }, { push: true });
  };
  return <Link href={trustHref(fleetId, params)} onClick={open} {...props}>{children}</Link>;
}

// The key acceptTrust sets (src/trust.js), as it reads in the file.
export const flagOf = key => `projects[${JSON.stringify(key)}].hasTrustDialogAccepted`;

function packageText(issue, byIssue) {
  const p = byIssue.get(issue);
  return p ? `${p.id} (#${issue})` : `#${issue}`;
}

// The confirm dialog for one target. Nothing is posted until Accept trust; a
// post that fails shows its error here and the dialog stays open.
function AcceptDialog({ fleetId, file, target, onClose, onAccepted }) {
  const titleId = useId();
  const [phase, setPhase] = useState({ status: 'confirm' });
  const running = phase.status === 'running';
  const close = () => { if (!running) onClose(); };
  const confirm = () => {
    setPhase({ status: 'running' });
    send('POST', `/api/fleets/${encodeURIComponent(fleetId)}/actions/trust`, { key: target.key }).then(
      () => onAccepted(),
      error => setPhase({ status: 'error', error }),
    );
  };
  return (
    <Dialog open onClose={close} aria-labelledby={titleId} fullWidth maxWidth="sm">
      <DialogTitle id={titleId}>{`Accept trust for ${target.repo}?`}</DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 1, overflowWrap: 'anywhere' }}>
          {`This trusts the workspace at ${target.key}, as accepting the trust dialog in Claude Code there does.`}
        </DialogContentText>
        <DialogContentText sx={{ mb: 1, overflowWrap: 'anywhere' }}>
          {`It sets ${flagOf(target.key)} to true in ${file}. The file is copied to a backup beside it first.`}
        </DialogContentText>
        <DialogContentText sx={{ overflowWrap: 'anywhere' }}>
          {`Workers launched into ${target.repo} will then use the repo's permissions.allow rules.`}
        </DialogContentText>
        {phase.status === 'error' && <Alert severity="error" sx={{ mt: 2 }}>{phase.error.message}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={running}>Cancel</Button>
        <Button onClick={confirm} variant="contained" disabled={running}>Accept trust</Button>
      </DialogActions>
    </Dialog>
  );
}

export default function Trust({ fleet, packages }) {
  const [state, setState] = useState({ status: 'loading' });
  const [reload, setReload] = useState(0);
  // The key of the target the dialog asks about, or null.
  const [asking, setAsking] = useState(null);
  const peer = Boolean(fleet.peer);

  useEffect(() => {
    if (peer) return undefined;
    let live = true;
    get(trustPath(fleet.id)).then(
      data => { if (live) setState({ status: 'ok', data }); },
      error => { if (live) setState({ status: 'error', error }); },
    );
    return () => { live = false; };
  }, [fleet.id, peer, reload]);

  let body;
  if (peer) body = <PeerNote drop={Boolean(fleet.drop)}>{'This fleet\'s clones are not on this machine: accept trust for them on the machine that runs it.'}</PeerNote>;
  else if (state.status === 'error') body = <Alert severity="error">{state.error.message}</Alert>;
  else if (state.status === 'loading') body = <Loading label="loading trust" />;
  else {
    const { file, targets } = state.data;
    const byIssue = new Map(((packages && packages.packages) || []).map(p => [p.issue, p]));
    const target = targets.find(t => t.key === asking && !t.trusted) || null;
    body = (
      <>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2, overflowWrap: 'anywhere' }}>
          {`Under claude -p a repo's permissions.allow rules are ignored until its workspace is trusted, so a launch into an untrusted clone is refused. Trust is recorded in ${file}.`}
        </Typography>
        <Table size="small" aria-label="Targets">
          <TableHead>
            <TableRow>
              <TableCell>Repo</TableCell>
              <TableCell>Key (the clone&apos;s path)</TableCell>
              <TableCell>Trust</TableCell>
              <TableCell>Packages held</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {targets.map(t => (
              <TableRow key={`${t.repo} ${t.key}`} data-repo={t.repo} data-trusted={String(Boolean(t.trusted))}>
                <TableCell>{t.repo}</TableCell>
                <TableCell sx={{ overflowWrap: 'anywhere', fontFamily: 'monospace' }}>{t.key}</TableCell>
                <TableCell>
                  <Chip size="small" color={t.trusted ? 'success' : 'warning'} label={t.trusted ? 'Trusted' : 'Not trusted'} />
                  {t.error && <Typography variant="body2" color="error" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>{t.error}</Typography>}
                </TableCell>
                <TableCell>{t.packages.length ? t.packages.map(i => packageText(i, byIssue)).join(', ') : 'none'}</TableCell>
                <TableCell align="right">
                  {!t.trusted && (
                    <Button size="small" variant="outlined" aria-label={`Accept trust for ${t.repo}`} onClick={() => setAsking(t.key)}>
                      Accept trust
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {target && (
          <AcceptDialog
            key={target.key}
            fleetId={fleet.id}
            file={file}
            target={target}
            onClose={() => setAsking(null)}
            onAccepted={() => { setAsking(null); setReload(n => n + 1); }}
          />
        )}
      </>
    );
  }

  return (
    <Box>
      <Typography variant="h5" component="h2" sx={{ mb: 2 }}>Trust</Typography>
      {body}
    </Box>
  );
}
