import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import CssBaseline from '@mui/material/CssBaseline';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { get } from './api.js';
import ActionButton from './components/actions/ActionButton.jsx';
import { countPackages } from './columns.js';
import { views } from './views/index.js';

export const theme = createTheme({
  palette: { primary: { main: '#1f4e79' } },
});

const NAV_WIDTH = 200;

// The tiles over every view, from GET /api/fleets/:id/packages.
function SummaryTiles({ packages }) {
  const n = countPackages(packages.packages);
  const tiles = [
    ['Packages', n.total],
    ['Queued', n.queued],
    ['Active', n.active],
    ['Blocked', n.blocked],
    ['Awaiting review', n.review],
    ['Merged', n.merged],
    ['Launchable', n.launchable],
  ];
  if (n.unplaced) tiles.push(['No column', n.unplaced]);
  return (
    <Stack direction="row" spacing={2} sx={{ mb: 3, flexWrap: 'wrap', rowGap: 2 }}>
      {tiles.map(([label, value]) => (
        <Paper key={label} role="group" aria-label={label} variant="outlined" sx={{ px: 2, py: 1, minWidth: 110 }}>
          <Typography variant="caption" color="text.secondary">{label}</Typography>
          <Typography variant="h5" data-testid="tile-value">{value}</Typography>
        </Paper>
      ))}
    </Stack>
  );
}

export default function App() {
  const [fleets, setFleets] = useState({ status: 'loading' });
  const [fleetId, setFleetId] = useState(null);
  const [packages, setPackages] = useState({ status: 'loading', fleetId: null });
  const [viewId, setViewId] = useState(views[0].id);
  // Bumped when an action finishes, so the packages are read again.
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    get('/api/fleets').then(
      r => {
        if (!live) return;
        setFleets({ status: 'ok', list: r.fleets });
        if (r.fleets.length) setFleetId(r.fleets[0].id);
      },
      e => { if (live) setFleets({ status: 'error', error: e }); },
    );
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (fleetId === null) return undefined;
    let live = true;
    get(`/api/fleets/${encodeURIComponent(fleetId)}/packages`).then(
      data => { if (live) setPackages({ status: 'ok', fleetId, data }); },
      e => { if (live) setPackages({ status: 'error', fleetId, error: e }); },
    );
    return () => { live = false; };
  }, [fleetId, reload]);

  const fleet = fleets.status === 'ok' ? fleets.list.find(f => f.id === fleetId) : null;
  // Packages read for another fleet than the picked one are not this fleet's:
  // until the picked fleet's read answers, it is loading.
  const current = packages.fleetId === fleetId ? packages : { status: 'loading' };
  const view = views.find(v => v.id === viewId);
  const View = view.Component;

  let body;
  if (fleets.status === 'error') body = <Alert severity="error">{fleets.error.message}</Alert>;
  else if (fleets.status === 'ok' && fleets.list.length === 0) body = <Alert severity="error">fleet-ui loaded no fleet config</Alert>;
  else if (current.status === 'error') body = <Alert severity="error">{current.error.message}</Alert>;
  else if (current.status === 'ok' && fleet) {
    body = (
      <>
        <SummaryTiles packages={current.data} />
        {/* A finished action remounts the view, so it reads its own data again. */}
        <View key={`${fleet.id}/${view.id}/${reload}`} fleet={fleet} packages={current.data} />
      </>
    );
  } else body = <CircularProgress aria-label="loading" />;

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <AppBar position="static">
        <Toolbar sx={{ gap: 2 }}>
          <Typography variant="h6" component="h1" sx={{ flexGrow: 1 }}>Fleet</Typography>
          {fleets.status === 'ok' && fleets.list.length > 0 && (
            <TextField
              select
              size="small"
              id="fleet-picker"
              label="Fleet"
              value={fleetId ?? ''}
              onChange={e => setFleetId(e.target.value)}
              SelectProps={{ native: true }}
              sx={{ minWidth: 200, bgcolor: 'background.paper', borderRadius: 1 }}
            >
              {fleets.list.map(f => (
                <option key={f.id} value={f.id}>{`${f.id} (${f.repo} #${f.epic})`}</option>
              ))}
            </TextField>
          )}
          {/* U2.1's actions, enabled once a fleet is loaded. */}
          {['dry-run', 'cycle'].map(action => (
            <ActionButton
              key={action}
              action={action}
              fleetId={fleet ? fleet.id : null}
              disabled={!fleet}
              onDone={() => setReload(n => n + 1)}
              buttonProps={{ variant: 'contained', color: 'inherit' }}
            />
          ))}
        </Toolbar>
      </AppBar>
      <Box sx={{ display: 'flex' }}>
        <Box component="nav" aria-label="Views" sx={{ width: NAV_WIDTH, flexShrink: 0, borderRight: 1, borderColor: 'divider', minHeight: 'calc(100vh - 64px)' }}>
          <List>
            {views.map(v => (
              <ListItemButton key={v.id} selected={v.id === viewId} onClick={() => setViewId(v.id)}>
                <ListItemText primary={v.label} />
              </ListItemButton>
            ))}
          </List>
        </Box>
        <Box component="main" sx={{ flexGrow: 1, p: 3, minWidth: 0 }}>
          {body}
        </Box>
      </Box>
    </ThemeProvider>
  );
}
