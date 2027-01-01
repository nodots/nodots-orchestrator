import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ActionButton from '../actions/ActionButton.jsx';
import { FleetDot } from '../FleetGroup.jsx';
import { optionText } from '../unblock/UnblockWizard.jsx';
import { localTime, relativeTime } from '../../time.js';

// The Needs you block of the Now view (A0.5): the items of ui/src/attention.js
// (A0.2), in the order it gives them. Every value is passed in: this file
// makes no request and reads no clock.
//
//   items          the items of attention()
//   unread         its unread: [{ fleet, error }], the fleets with a failed read
//   stale          true when a read shown here is kept from an earlier read,
//                  because the newest one failed
//   fleets         the entries of GET /api/fleets, for each item's dot and, for
//                  a read-only item, the machine it is decided on
//   packages       { <fleet id>: the answer of GET /api/fleets/:id/packages },
//                  for the age of an item made from a row
//   blockers       { <fleet id>: the answer of GET /api/fleets/:id/blockers },
//                  for the text of an unread BLOCKER.md
//   now            the time, in milliseconds
//   onDecide       called with (item, option key) when an option is chosen, and
//                  with (item) alone for the latch or an item with no option:
//                  the view opens the unblock wizard at that item
//   onOpenWorkers  called with the fleet's id by a stalled item
//   headingId      the id of the block's heading, which names its section
//
// Each item shows its kind, fleet, package, reason and age, then its action:
//   decide          its question and its options as buttons, the recommended
//                   one first and marked
//   latched         one button, which opens the wizard at the latch
//   merge           Merge (recommended) and Open PR
//   ci-red          Send back to worker (recommended) and Rerun failed checks;
//                   once sent back, `sent back, waits for the next cycle`
//                   until the PR's head or the package's session changes
//   stalled         Run cycle and Open worker
//   blocker-unread  the text of the file, and Open worker (no Run cycle: a cycle
//                   would relaunch a worker over a file nobody read)
//   checks-unknown  a link to the PR
// Every item with a PR keeps the link to it. Each button but the links goes
// through a confirm dialog (components/actions/ActionButton.jsx).
// A read-only item (a peer's or a drop fleet's), and a PR on Gitea, has no
// button: its options are text, with the machine it is decided on.
//
//   sessions, configs  like packages, per fleet: the session marks that tell a
//                      sent-back item from a worker's new attempt, and the
//                      forges of the config (a Gitea PR has no button)
//   sentBack           { <item key>: { head, session } } the items sent back
//   onSettled          called with (item, action, { result } | { error }) when
//                      the dialog of an action is closed after a run; the view
//                      reads the packages again, fresh
//   onBusy             called with true and false as an action dialog opens and
//                      closes
//
// `Nothing needs you` is said only when there is no item, no fleet with a
// failed read and no kept read. A fleet with a failed read is named with its
// error.

export const KIND_LABELS = {
  latched: 'Fleet latched',
  decide: 'Decision',
  'blocker-unread': 'BLOCKER.md not recognized',
  'ci-red': 'Checks failed',
  merge: 'Ready to merge',
  'checks-unknown': 'Checks not known',
  stalled: 'Stalled',
};

export const NOTHING = 'Nothing needs you';

// A URL from the tracker or a peer is untrusted: only http(s) is a link.
const httpUrl = url => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null);
const own = (map, id) => (map && Object.prototype.hasOwnProperty.call(map, id) ? map[id] : null);

// "N3.4 queues and admin show names": the id, then the title unless the title
// starts with the id, as a package's does. null for an item with neither.
function packageText(item) {
  const id = item.package === null || item.package === undefined ? null : String(item.package);
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  if (id === null) return title || null;
  if (!title) return id;
  return title.startsWith(id) ? title : `${id} ${title}`;
}

// The row of an item's package in its fleet's packages answer, or null.
function rowOf(packages, item) {
  const answer = own(packages, item.fleet);
  const rows = answer && Array.isArray(answer.packages) ? answer.packages : [];
  return rows.find(r => r && r.issue === item.issue) || null;
}

// When the item arose: the inbox item's raisedAt, or the last activity of its
// row. null when neither is known.
function arose(item, row) {
  if (item.item) return item.item.raisedAt || null;
  return (row && row.lastActivity && row.lastActivity.at) || null;
}

// The options of an inbox item, the recommended one first; the others keep
// their order.
function optionsOf(inboxItem) {
  const options = Array.isArray(inboxItem.options) ? inboxItem.options : [];
  return [...options.filter(o => o.key === inboxItem.recommended), ...options.filter(o => o.key !== inboxItem.recommended)];
}

const decisionName = inboxItem => inboxItem.decisionId || inboxItem.id;

const WRAP = { minWidth: 0, overflowWrap: 'anywhere' };
const OPTION = { textTransform: 'none', textAlign: 'left', justifyContent: 'flex-start', whiteSpace: 'normal', overflowWrap: 'anywhere' };
const WIZARD = 'Open the unblock wizard';

function PrLink({ pr }) {
  if (!pr || pr.number === undefined || pr.number === null) return null;
  const url = httpUrl(pr.url);
  const text = `PR #${pr.number}`;
  return url !== null
    ? <Link variant="body2" href={url} target="_blank" rel="noreferrer">{text}</Link>
    : <Typography component="span" variant="body2" color="text.secondary">{text}</Typography>;
}

// What a decide or latched item offers: buttons, or for a read-only one its
// options as text and where it is decided.
function Decision({ item, fleet, onDecide }) {
  const inboxItem = item.item;
  const options = optionsOf(inboxItem);
  const name = `Options of ${decisionName(inboxItem)}`;
  if (item.readOnly) {
    const host = fleet && typeof fleet.host === 'string' && fleet.host ? fleet.host : null;
    return (
      <>
        {options.length > 0 && (
          <Box component="ul" aria-label={name} sx={{ m: 0, pl: 3 }}>
            {options.map(o => <Typography key={o.key} component="li" variant="body2" sx={WRAP}>{optionText(inboxItem, o)}</Typography>)}
          </Box>
        )}
        <Typography variant="body2" color="text.secondary" sx={WRAP}>
          {host !== null ? `Decided on ${host}, the machine this fleet runs on.` : 'Decided on the machine this fleet runs on.'}
        </Typography>
      </>
    );
  }
  const can = typeof onDecide === 'function';
  // The latch opens the wizard at the latch; so does an item with no option.
  if (item.kind === 'latched' || options.length === 0) {
    return <Box><Button size="small" variant="contained" disabled={!can} onClick={() => onDecide(item)}>{WIZARD}</Button></Box>;
  }
  return (
    <Stack role="group" aria-label={name} direction="row" sx={{ flexWrap: 'wrap', gap: 1, alignItems: 'flex-start' }}>
      {options.map(o => (
        <Button
          key={o.key}
          size="small"
          variant={o.key === inboxItem.recommended ? 'contained' : 'outlined'}
          disabled={!can}
          onClick={() => onDecide(item, o.key)}
          sx={OPTION}
        >
          {optionText(inboxItem, o)}
        </Button>
      ))}
    </Stack>
  );
}

function UnreadBlocker({ item, blockers }) {
  const answer = own(blockers, item.fleet);
  const list = answer && Array.isArray(answer.blockers) ? answer.blockers : [];
  const entry = list.find(b => b && b.issue === item.issue && b.recognized === false);
  if (!entry || typeof entry.text !== 'string') {
    return <Typography variant="body2" color="text.secondary">The text of the file was not read.</Typography>;
  }
  return (
    <Box
      component="pre"
      aria-label={`BLOCKER.md of ${item.package ?? `issue ${item.issue}`}`}
      sx={{ m: 0, p: 1, bgcolor: 'action.hover', borderRadius: 1, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 13, maxHeight: 320, overflowY: 'auto' }}
    >
      {entry.text}
    </Box>
  );
}

export const SENT_BACK = 'sent back, waits for the next cycle';

// What a session of the package looks like now: changes when a worker is
// launched (a new attempt) or the session moves on. '' for none.
export function sessionMark(sessions, issue) {
  const s = Array.isArray(sessions) ? sessions.find(x => x && x.issue === issue) : null;
  return s ? `${s.id}:${s.attempt}:${s.status}` : '';
}

// Whether a fleet's forge is Gitea, as its config file names it. Not known is
// not Gitea: the merge route itself refuses a Gitea PR with the reason.
const isGitea = (config, repo) => {
  const forges = config && config.raw && config.raw.forges;
  const f = forges && Object.prototype.hasOwnProperty.call(forges, repo) ? forges[repo] : null;
  return Boolean(f && f.type === 'gitea');
};

// Whether the item was sent back and nothing has changed since: the head and
// the session are those it was sent back at.
function isSent(sentBack, item, sessions) {
  const mark = sentBack && sentBack[item.key];
  if (!mark || !item.pr) return false;
  return mark.head === item.pr.head && mark.session === sessionMark(sessions && sessions.sessions, item.issue);
}

const HEAD = /^[0-9a-f]{40}$/;
const checksText = ci => (ci ? `${ci.state} (${ci.pass} pass, ${ci.fail} fail, ${ci.pending} pending)` : 'not known');
const stampText = stamp => (!stamp ? 'no VERIFIED stamp' : stamp.current ? `VERIFIED stamp current (${stamp.suite})` : 'the VERIFIED stamp names an older commit');

// What the merge dialog names: the PR, its head, its checks and its stamp.
function MergeDetail({ pr, stamp }) {
  return (
    <Box component="dl" aria-label="Pull request" sx={{ m: 0, mt: 1, display: 'grid', gridTemplateColumns: 'max-content 1fr', columnGap: 2, rowGap: 0.5, overflowWrap: 'anywhere' }}>
      <Typography component="dt" variant="body2" color="text.secondary">Pull request</Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0 }}>{`${pr.repo}#${pr.number}`}</Typography>
      <Typography component="dt" variant="body2" color="text.secondary">Head</Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0 }}>{pr.head}</Typography>
      <Typography component="dt" variant="body2" color="text.secondary">Checks</Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0 }}>{checksText(pr.ci)}</Typography>
      <Typography component="dt" variant="body2" color="text.secondary">Stamp</Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0 }}>{stampText(stamp)}</Typography>
    </Box>
  );
}

// The buttons that clear an item (A1.3), or null when it has none: a peer's or
// a drop fleet's item, a Gitea PR, or a PR with no head has links and no button.
// The recommended one is first and contained.
function Actions({ item, fleet, row, config, sent, onSettled, onBusy, onOpenWorkers }) {
  if (item.readOnly || !fleet || fleet.peer || fleet.drop) return null;
  const pr = item.pr;
  const openWorker = typeof onOpenWorkers === 'function'
    ? <Button size="small" variant={item.kind === 'blocker-unread' ? 'contained' : 'outlined'} onClick={() => onOpenWorkers(item.fleet)}>Open worker</Button>
    : null;
  const group = buttons => <Stack role="group" aria-label={`Actions of ${item.package ?? `issue ${item.issue}`}`} direction="row" sx={{ flexWrap: 'wrap', gap: 1, alignItems: 'flex-start' }}>{buttons}</Stack>;
  const settled = action => answer => onSettled(item, action, answer);

  if (item.kind === 'stalled') {
    return group(
      <>
        <ActionButton fleetId={item.fleet} action="cycle" onSettled={settled('cycle')} onBusy={onBusy} buttonProps={{ size: 'small', variant: 'contained' }} />
        {openWorker}
      </>,
    );
  }
  if (item.kind === 'blocker-unread') return openWorker ? group(openWorker) : null;

  if ((item.kind !== 'merge' && item.kind !== 'ci-red') || !pr || typeof pr.head !== 'string' || !HEAD.test(pr.head) || !Number.isSafeInteger(item.issue)) return null;
  if (isGitea(config, pr.repo)) return null;
  const common = { fleetId: item.fleet, issue: item.issue, head: pr.head, subject: `${pr.repo}#${pr.number}`, onBusy };
  if (item.kind === 'merge') {
    const url = httpUrl(pr.url);
    return group(
      <>
        <ActionButton {...common} onSettled={settled('merge')} action="merge" detail={<MergeDetail pr={pr} stamp={row && row.stamp} />} buttonProps={{ size: 'small', variant: 'contained' }} />
        {url !== null && <Button size="small" variant="outlined" component="a" href={url} target="_blank" rel="noreferrer">Open PR</Button>}
      </>,
    );
  }
  if (sent) return <Typography variant="body2" color="text.secondary" data-part="sent-back">{SENT_BACK}</Typography>;
  return group(
    <>
      <ActionButton {...common} onSettled={settled('send-back')} action="send-back" buttonProps={{ size: 'small', variant: 'contained' }} />
      <ActionButton {...common} onSettled={settled('rerun-checks')} action="rerun-checks" buttonProps={{ size: 'small', variant: 'outlined' }} />
    </>,
  );
}

function Item({ item, fleet, row, config, sent, blockers, now, onDecide, onSettled, onBusy, onOpenWorkers }) {
  const pkg = packageText(item);
  const at = arose(item, row);
  const ago = relativeTime(at, now);
  const issueUrl = httpUrl((item.item && item.item.url) || (row && row.url));
  const label = KIND_LABELS[item.kind] || item.kind;
  const hasIssue = item.issue !== null && item.issue !== undefined;

  let action = null;
  const actions = item.item ? null : <Actions item={item} fleet={fleet} row={row} config={config} sent={sent} onSettled={onSettled} onBusy={onBusy} onOpenWorkers={onOpenWorkers} />;
  if (item.item) action = <Decision item={item} fleet={fleet} onDecide={onDecide} />;
  else if (item.kind === 'blocker-unread') action = <><UnreadBlocker item={item} blockers={blockers} />{actions}</>;
  else action = actions;

  return (
    <Box
      component="li"
      tabIndex={-1}
      data-kind={item.kind}
      data-fleet={item.fleet}
      data-key={item.key}
      aria-label={[label, item.fleet, pkg].filter(Boolean).join(', ')}
      sx={{ py: 1.5, borderTop: 1, borderColor: 'divider', display: 'flex', flexDirection: 'column', rowGap: 0.75, minWidth: 0, '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 } }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.5, minWidth: 0 }}>
        <Chip size="small" color={item.level} label={label} data-part="kind" sx={{ maxWidth: '100%' }} />
        {/* The dot stays beside the name it colors when the line wraps. */}
        <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', columnGap: 1, minWidth: 0 }}>
          <FleetDot fleet={fleet} />
          <Typography component="span" variant="body2" data-part="fleet" sx={{ fontWeight: 600, ...WRAP }}>{item.fleet}</Typography>
        </Box>
        {pkg !== null && <Typography component="span" variant="body2" data-part="package" sx={WRAP}>{pkg}</Typography>}
        {hasIssue && (issueUrl !== null
          ? <Link variant="body2" href={issueUrl} target="_blank" rel="noreferrer">{`issue ${item.issue}`}</Link>
          : <Typography component="span" variant="body2" color="text.secondary">{`issue ${item.issue}`}</Typography>)}
        {!item.item && <PrLink pr={item.pr} />}
        {ago !== null && (
          <Typography component="time" variant="body2" color="text.secondary" data-part="age" dateTime={at} title={localTime(at)}>{ago}</Typography>
        )}
      </Box>
      {item.reason && <Typography variant="body2" data-part="reason" sx={WRAP}>{item.reason}</Typography>}
      {action}
    </Box>
  );
}

export default function Needs({ items, unread, stale = false, fleets, packages, sessions, configs, sentBack, blockers, now, onDecide, onSettled, onBusy, onOpenWorkers, headingId }) {
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new TypeError(`Needs: now must be a time in milliseconds, got ${JSON.stringify(now)}`);
  if (!Array.isArray(items) || !Array.isArray(unread)) throw new TypeError('Needs: items and unread must be what ui/src/attention.js gives');
  const fleetOf = id => (Array.isArray(fleets) ? fleets.find(f => f && f.id === id) : null) || null;
  const allRead = unread.length === 0 && !stale;
  // A count of none is given only when every read is current: (0) says nothing needs you.
  const heading = items.length > 0 || allRead ? `Needs you (${items.length})` : 'Needs you';

  return (
    <Box component="section" aria-labelledby={headingId}>
      <Typography id={headingId} variant="h6" component="h3" sx={{ mb: 1 }}>{heading}</Typography>
      {unread.map(u => <Alert key={u.fleet} severity="error" sx={{ mb: 1, overflowWrap: 'anywhere' }}>{`${u.fleet}: not read: ${u.error}`}</Alert>)}
      {items.length === 0 && (
        <Typography variant="body2" color="text.secondary">{allRead ? NOTHING : 'Not known whether anything needs you: not every read is current.'}</Typography>
      )}
      {items.length > 0 && (
        <Box component="ul" aria-label="needs you" sx={{ listStyle: 'none', m: 0, p: 0, borderBottom: 1, borderColor: 'divider' }}>
          {items.map(item => (
            <Item
              key={item.key}
              item={item}
              fleet={fleetOf(item.fleet)}
              row={rowOf(packages, item)}
              config={own(configs, item.fleet)}
              sent={isSent(sentBack, item, own(sessions, item.fleet))}
              blockers={blockers}
              now={now}
              onDecide={onDecide}
              onSettled={onSettled || (() => {})}
              onBusy={onBusy}
              onOpenWorkers={onOpenWorkers}
            />
          ))}
        </Box>
      )}
    </Box>
  );
}
