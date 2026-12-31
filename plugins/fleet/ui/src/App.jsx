import { useEffect, useMemo, useState } from 'react';
import Alert from '@mui/material/Alert';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import CssBaseline from '@mui/material/CssBaseline';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import Tooltip from '@mui/material/Tooltip';
import { ThemeProvider } from '@mui/material/styles';
import { get } from './api.js';
import { keepOnHistory, useUrlParams } from './urlState.js';
import ActionButton from './components/actions/ActionButton.jsx';
import CloseFleetButton from './components/actions/CloseFleetButton.jsx';
import UnblockButton from './components/unblock/UnblockButton.jsx';
import FleetGroup, { ALL_FLEETS, DropBadge, FleetDot, fleetColor } from './components/FleetGroup.jsx';
import { countPackages } from './columns.js';
import { allViews } from './views/index.js';
import { MERGED_SECTION_ID } from './views/Board.jsx';
import { initialMode, keepMode, makeTheme } from './theme.js';
import Loading from './components/Loading.jsx';
import ViewIcon from './components/ViewIcon.jsx';

const NAV_WIDTH = 200;
// The collapsed nav: an icon rail, one icon button per view.
const RAIL_WIDTH = 56;
// The band under the app bar, in the picked fleet's color (G0.11).
const BAND_HEIGHT = 4;

// The one style of the header's buttons: outlined in the app bar's text color,
// readable on the bar in both modes. theme.js keeps a disabled one readable.
const HEADER_BUTTON = { variant: 'outlined', color: 'inherit' };

// The tiles over every view, from GET /api/fleets/:id/packages. Blocked counts
// the Board's Blocked column. Merged is a button: it opens the Board with its
// Merged section expanded (merged=1) and scrolls to it.
function SummaryTiles({ packages, onOpenMerged }) {
  const n = countPackages(packages.packages);
  const tiles = [
    ['Packages', n.total],
    ['Backlog', n.backlog],
    ['Blocked', n.blocked],
    ['Queued', n.queued],
    ['Active', n.active],
    ['Awaiting review', n.review],
    ['Merged', n.merged, onOpenMerged],
    ['Launchable', n.launchable],
  ];
  const body = (label, value) => (
    <>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      <Typography variant="h5" data-testid="tile-value">{value}</Typography>
    </>
  );
  return (
    <Stack direction="row" spacing={2} sx={{ mb: 3, flexWrap: 'wrap', rowGap: 2 }}>
      {tiles.map(([label, value, onClick]) => (
        <Paper key={label} role="group" aria-label={label} variant="outlined" sx={{ minWidth: 110, overflow: 'hidden', ...(onClick ? {} : { px: 2, py: 1 }) }}>
          {onClick
            ? (
              <ButtonBase
                aria-label={`Show ${n.merged} merged`}
                onClick={onClick}
                sx={{ display: 'block', textAlign: 'left', width: '100%', px: 2, py: 1, '&:hover': { bgcolor: 'action.hover' } }}
              >
                {body(label, value)}
              </ButtonBase>
            )
            : body(label, value)}
        </Paper>
      ))}
    </Stack>
  );
}

const packagesPath = id => `/api/fleets/${encodeURIComponent(id)}/packages`;

// How often the packages are read again while the page is visible.
export const REFRESH_MS = 30 * 1000;

// readPackages(fleetId, list) -> Promise<packages state>: one fleet's packages,
// or with list (All fleets) every listed fleet's, each its own answer or error.
// Never rejects: a failed read is an error state.
function readPackages(fleetId, list) {
  if (list) {
    return Promise.all(list.map(fleet => get(packagesPath(fleet.id)).then(
      data => ({ fleet, status: 'ok', data }),
      error => ({ fleet, status: 'error', error }),
    ))).then(entries => ({ status: 'ok', fleetId, entries }));
  }
  return get(packagesPath(fleetId)).then(
    data => ({ status: 'ok', fleetId, data }),
    error => ({ status: 'error', fleetId, error }),
  );
}

// A timed read's state over the last one: an error keeps the last data read
// for the same fleet; in All fleets, per fleet.
function keepLast(prev, next) {
  if (prev.fleetId !== next.fleetId || prev.status !== 'ok') return next;
  if (next.status === 'error') return prev;
  if (!next.entries) return next;
  const before = new Map((prev.entries || []).map(e => [e.fleet.id, e]));
  return {
    ...next,
    entries: next.entries.map(e => (e.status === 'error' && before.get(e.fleet.id)?.status === 'ok' ? before.get(e.fleet.id) : e)),
  };
}

// The nav rail and Show closed fleets are settings, not places: Back and
// Forward leave them as they are.
keepOnHistory('nav', 'closed');

// The fleet shown: the URL's, if the list shows it, or All fleets; else, for a
// view that opens on All fleets (preferAll: Now), All fleets when the list
// shows a fleet; else the first open fleet shown; else the first shown; else
// none.
function pickFleet(fleets, wanted, preferAll) {
  if (fleets.status !== 'ok') return null;
  if (wanted === ALL_FLEETS) return ALL_FLEETS;
  if (fleets.list.some(f => f.id === wanted)) return wanted;
  if (preferAll && fleets.list.length > 0) return ALL_FLEETS;
  const first = fleets.list.find(f => f.closed !== true) || fleets.list[0];
  return first ? first.id : null;
}

export default function App() {
  const [loaded, setFleets] = useState({ status: 'loading' });
  // The view, the fleet, the nav rail and Show closed fleets live in the URL
  // fragment (urlState.js), so a refresh or a copied link opens the same place.
  // A missing or unknown value is the default: Board, the first open fleet
  // (All fleets on Now), the nav expanded, closed fleets hidden.
  const [params, setParams] = useUrlParams();
  // A hidden view (Trust) is opened by its URL; the nav does not list it.
  const viewId = allViews.some(v => v.id === params.view) ? params.view : allViews[0].id;
  const setViewId = id => setParams({ view: id }, { push: true });
  const view = allViews.find(v => v.id === viewId);
  const View = view.Component;
  const showClosed = params.closed === '1';
  const setShowClosed = on => setParams({ closed: on ? '1' : null });
  // Bumped by a close or reopen: the fleets are read again, their status fresh.
  const [fleetsReload, setFleetsReload] = useState(0);
  // A closed fleet (fleet close: its epic is closed) is left out unless
  // "Show closed fleets" is on. Every view, and All fleets, reads this list.
  const fleets = useMemo(() => (loaded.status === 'ok' && !showClosed
    ? { ...loaded, list: loaded.list.filter(f => f.closed !== true) }
    : loaded), [loaded, showClosed]);
  const closedCount = loaded.status === 'ok' ? loaded.list.filter(f => f.closed === true).length : 0;
  // A picked fleet that the list does not show gives way to the first it does.
  const fleetId = pickFleet(fleets, params.fleet, View.allFleetsDefault === true);
  // ...and leaves the URL, in place, so the switch turned back on, or a
  // refresh, does not return to it.
  const staleFleet = params.fleet !== undefined && fleets.status === 'ok' && fleetId !== params.fleet;
  useEffect(() => {
    if (staleFleet) setParams({ fleet: null });
  }, [staleFleet, setParams]);
  const setFleetId = id => setParams({ fleet: id }, { push: true });
  const [packages, setPackages] = useState({ status: 'loading', fleetId: null });
  // The Merged tile: the Board, its Merged section expanded. The Board scrolls
  // to the section when it opens; when it is open already, this does.
  const openMerged = () => {
    const already = viewId === 'board' && params.merged === '1';
    setParams({ view: 'board', merged: '1' }, { push: true });
    if (already) {
      const el = document.getElementById(MERGED_SECTION_ID);
      if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start' });
    }
  };
  // The nav collapsed to an icon rail (nav=rail). Expanded by default.
  const navCollapsed = params.nav === 'rail';
  const toggleNav = () => setParams({ nav: navCollapsed ? null : 'rail' });
  // Bumped when an action finishes, so the packages are read again.
  const [reload, setReload] = useState(0);
  const all = fleetId === ALL_FLEETS;
  const [mode, setMode] = useState(initialMode);
  const theme = useMemo(() => makeTheme(mode), [mode]);
  const toggleMode = () => {
    const next = mode === 'dark' ? 'light' : 'dark';
    keepMode(next);
    setMode(next);
  };

  useEffect(() => {
    let live = true;
    // Whether each fleet is closed comes from its epic (GET /api/fleet-status).
    // A status that cannot be read leaves every fleet shown.
    Promise.all([get('/api/fleets'), get(`/api/fleet-status${fleetsReload ? '?refresh=1' : ''}`).catch(() => ({ fleets: {} }))]).then(
      ([r, status]) => {
        if (!live) return;
        const closed = id => (status.fleets && status.fleets[id] ? status.fleets[id].closed : null);
        r = { fleets: r.fleets.map(f => ({ ...f, closed: closed(f.id) })) };
        setFleets({ status: 'ok', list: r.fleets });
      },
      e => { if (live) setFleets({ status: 'error', error: e }); },
    );
    return () => { live = false; };
  }, [fleetsReload]);

  // One fleet: its packages. All fleets: every fleet's, each its own answer or
  // error, so a fleet that fails hides no other.
  useEffect(() => {
    if (fleetId === null || (all && fleets.status !== 'ok')) return undefined;
    let live = true;
    readPackages(fleetId, all ? fleets.list : null).then(next => { if (live) setPackages(next); });
    return () => { live = false; };
  }, [fleetId, all, fleets, reload]);

  // Every REFRESH_MS while the page is visible, and once when it becomes
  // visible again, the packages are read again and replaced in place: reload
  // is not bumped, so the view is not remounted. A read that fails keeps the
  // last data; a read still in flight skips the tick.
  useEffect(() => {
    if (fleetId === null || (all && fleets.status !== 'ok')) return undefined;
    let live = true;
    let busy = false;
    const read = () => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      readPackages(fleetId, all ? fleets.list : null).then(next => {
        busy = false;
        if (live) setPackages(prev => keepLast(prev, next));
      });
    };
    const timer = setInterval(read, REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') read(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [fleetId, all, fleets]);

  const fleet = fleets.status === 'ok' ? fleets.list.find(f => f.id === fleetId) : null;
  // The band's color: the picked fleet's, in this mode; null for All fleets
  // (no one fleet), no fleet, and a fleet with no color.
  const band = fleetColor(fleet, mode);
  // Packages read for another fleet than the picked one are not this fleet's:
  // until the picked fleet's read answers, it is loading.
  const current = packages.fleetId === fleetId ? packages : { status: 'loading' };

  let body;
  if (fleets.status === 'error') body = <Alert severity="error">{fleets.error.message}</Alert>;
  else if (fleets.status === 'ok' && fleets.list.length === 0 && closedCount) body = <Alert severity="info">{`Every fleet here is closed (${closedCount}). Switch on Show closed fleets to see them.`}</Alert>;
  else if (fleets.status === 'ok' && fleets.list.length === 0) body = <Alert severity="error">fleet-ui loaded no fleet config</Alert>;
  // A standalone view (Now) makes its own reads: it takes the fleets shown,
  // all of them or the one picked, and waits for no packages read of the
  // shell's. It has no summary tiles over it, and a packages read that fails
  // is its own to show.
  else if (View.standalone && fleets.status === 'ok' && (all || fleet)) {
    body = <View key={`${fleetId}/${view.id}/${reload}`} fleets={all ? fleets.list : [fleet]} />;
  } else if (current.status === 'error') body = <Alert severity="error">{current.error.message}</Alert>;
  else if (current.status === 'ok' && all) {
    const loaded = current.entries.filter(e => e.status === 'ok');
    body = (
      <>
        <SummaryTiles packages={{ packages: loaded.flatMap(e => e.data.packages) }} onOpenMerged={openMerged} />
        {/* A view that shows every fleet itself takes them all; any other is shown once per fleet. */}
        {View.allFleets
          ? <View key={`${ALL_FLEETS}/${view.id}/${reload}`} all={current.entries} />
          : current.entries.map(entry => (
            <FleetGroup key={`${entry.fleet.id}/${view.id}/${reload}`} entry={entry}>
              {data => <View fleet={entry.fleet} packages={data} />}
            </FleetGroup>
          ))}
      </>
    );
  } else if (current.status === 'ok' && fleet) {
    body = (
      <>
        <SummaryTiles packages={current.data} onOpenMerged={openMerged} />
        {/* A finished action remounts the view, so it reads its own data again. */}
        <View key={`${fleet.id}/${view.id}/${reload}`} fleet={fleet} packages={current.data} />
      </>
    );
  } else body = <Loading label="loading" variant="board" />;

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <AppBar position="static">
        {/* A0.5: the bar's entries wrap onto a second row on a narrow page
            (390 px), so the page has no horizontal scroll; on a page wide
            enough for them it is one row, as before. */}
        <Toolbar sx={{ columnGap: 2, rowGap: 1, flexWrap: 'wrap' }}>
          <Typography variant="h6" component="h1" sx={{ flexGrow: 1 }}>Nodots Agent Fleet</Typography>
          {fleets.status === 'ok' && fleets.list.length > 0 && (
            // G0.11: an MUI Select, not a native one, whose options cannot
            // show a dot. Each fleet's entry is its color's dot and its
            // label; All fleets has no dot. The closed picker shows the
            // picked entry, dot included. Its name is its label alone.
            <TextField
              select
              size="small"
              id="fleet-picker"
              label="Fleet"
              value={fleetId ?? ''}
              onChange={e => setFleetId(e.target.value)}
              // Named by its label alone, "Fleet", as the native one was; MUI
              // would add the picked entry's text, which is its value.
              SelectProps={{ SelectDisplayProps: { 'aria-labelledby': 'fleet-picker-label' } }}
              sx={{ minWidth: 200, bgcolor: 'background.paper', borderRadius: 1 }}
            >
              {fleets.list.map(f => (
                <MenuItem key={f.id} value={f.id}>
                  <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1 }}>
                    <FleetDot fleet={f} />
                    {`${f.id} (${f.repo} #${f.epic})${f.closed === true ? ' · closed' : ''}`}
                  </Box>
                </MenuItem>
              ))}
              <MenuItem value={ALL_FLEETS}>All fleets</MenuItem>
            </TextField>
          )}
          {/* A drop fleet's snapshot age and staleness, beside the fleet it names. */}
          {!all && fleet && fleet.drop && current.status === 'ok' && <DropBadge snapshot={current.data.snapshot} />}
          {/* U2.1's actions, enabled once a fleet is loaded. A peer's run on
              its own machine, and All fleets is no one fleet: neither has them. */}
          {!all && !(fleet && fleet.peer) && ['dry-run', 'cycle'].map(action => (
            <ActionButton
              key={action}
              action={action}
              fleetId={fleet ? fleet.id : null}
              disabled={!fleet}
              onDone={() => setReload(n => n + 1)}
              buttonProps={HEADER_BUTTON}
            />
          ))}
          {/* UW: the unblock wizard, on a fleet with blocked items. A peer's
              is a guide only; All fleets is no one fleet. A drop fleet is
              read-only and has no entry here (J0.11): its Blocked cards keep
              Decide, which opens the wizard as a guide. */}
          {!all && fleet && !fleet.drop && (
            <UnblockButton
              key={fleet.id}
              fleet={fleet}
              reload={reload}
              lock={current.status === 'ok' && current.data ? current.data.lock : undefined}
              onClosed={() => setReload(n => n + 1)}
              buttonProps={HEADER_BUTTON}
            />
          )}
          {closedCount > 0 && (
            <FormControlLabel
              control={<Switch checked={showClosed} onChange={e => setShowClosed(e.target.checked)} color="default" />}
              label={`Show closed fleets (${closedCount})`}
            />
          )}
          {!all && fleet && !fleet.peer && (
            <CloseFleetButton
              fleet={fleet}
              onDone={() => { setFleetsReload(n => n + 1); setReload(n => n + 1); }}
              buttonProps={HEADER_BUTTON}
            />
          )}
          <FormControlLabel
            control={<Switch checked={mode === 'dark'} onChange={toggleMode} color="default" />}
            label="Dark mode"
          />
        </Toolbar>
      </AppBar>
      {/* G0.11: with one fleet picked, a band in its color under the app bar.
          All fleets, and a fleet with no color, have none. It is out of the
          flow, at the place it would have in it: it lies over the top 4 px of
          the page's padding and moves nothing, so the page is laid out the
          same with it and without. */}
      {band !== null && (
        <Box
          aria-hidden
          data-fleet-band={fleet.color}
          sx={{ position: 'absolute', left: 0, width: '100%', pointerEvents: 'none' }}
          style={{ height: BAND_HEIGHT, backgroundColor: band }}
        />
      )}
      <Box sx={{ display: 'flex' }}>
        {/* The sidebar: the toggle, then the nav. The toggle is in neither the
            nav, which holds only the view buttons, nor the app bar, which
            holds no button for a peer or All fleets. */}
        <Box
          sx={{
            width: navCollapsed ? RAIL_WIDTH : NAV_WIDTH,
            flexShrink: 0,
            overflowX: 'hidden',
            borderRight: 1,
            borderColor: 'divider',
            minHeight: 'calc(100vh - 64px)',
            transition: t => t.transitions.create('width', { duration: t.transitions.duration.shorter }),
          }}
        >
          <Box sx={{ display: 'flex', justifyContent: navCollapsed ? 'center' : 'flex-end', px: navCollapsed ? 0 : 1, pt: 1 }}>
            <IconButton
              aria-label={navCollapsed ? 'Expand navigation' : 'Collapse navigation'}
              aria-expanded={!navCollapsed}
              aria-controls="views-nav"
              onClick={toggleNav}
            >
              <ViewIcon name="menu" />
            </IconButton>
          </Box>
          <Box component="nav" id="views-nav" aria-label="Views" data-collapsed={String(navCollapsed)}>
            <List>
              {allViews.filter(v => !v.hidden).map(v => (navCollapsed
                ? (
                  <Tooltip key={v.id} title={v.label} placement="right">
                    <ListItemButton
                      aria-label={v.label}
                      selected={v.id === viewId}
                      onClick={() => setViewId(v.id)}
                      sx={{ justifyContent: 'center', px: 0 }}
                    >
                      <ListItemIcon sx={{ minWidth: 0 }}><ViewIcon name={v.icon} /></ListItemIcon>
                    </ListItemButton>
                  </Tooltip>
                )
                : (
                  <ListItemButton key={v.id} selected={v.id === viewId} onClick={() => setViewId(v.id)}>
                    <ListItemText primary={v.label} />
                  </ListItemButton>
                )))}
            </List>
          </Box>
        </Box>
        <Box component="main" sx={{ flexGrow: 1, p: 3, minWidth: 0 }}>
          {body}
        </Box>
      </Box>
    </ThemeProvider>
  );
}
