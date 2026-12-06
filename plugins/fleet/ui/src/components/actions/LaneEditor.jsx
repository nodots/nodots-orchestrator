import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';

// The lane editor in the Edit lane dialog: a package's SCOPE.json allowed and
// forbidden paths, as fleet lane changes them. A listed path's delete marks it
// to drop (click again to keep); a typed path is added. value:
// { allow, disallow, unforbid }, the globs fleet lane receives.
export const emptyLane = { allow: [], disallow: [], unforbid: [] };

// The forbidden "<dir>/**" globs that cover a path, the rule scope.js applies.
export function coveringForbidden(pathGlob, forbidden) {
  return forbidden.filter(f => {
    const dir = /^(.*?)\/\*\*$/.exec(f);
    return f === pathGlob || (dir && (pathGlob === dir[1] || pathGlob.startsWith(`${dir[1]}/`)));
  });
}

export function laneChanged(v) {
  return v.allow.length + v.disallow.length + v.unforbid.length > 0;
}

const toggle = (list, x) => (list.includes(x) ? list.filter(y => y !== x) : [...list, x]);
const safe = g => g !== '' && g === g.trim() && !g.startsWith('/') && !g.startsWith('-') && !g.split('/').includes('..');

export default function LaneEditor({ allowed, forbidden, value, onChange }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const g = draft.trim();
    if (!safe(g) || allowed.includes(g) || value.allow.includes(g)) return;
    onChange({ ...value, allow: [...value.allow, g] });
    setDraft('');
  };
  const stillForbidden = value.allow.flatMap(g => coveringForbidden(g, forbidden).filter(f => !value.unforbid.includes(f)).map(f => [g, f]));
  return (
    <Box sx={{ mt: 2 }}>
      <Typography variant="subtitle2" component="h3">Allowed paths</Typography>
      <Stack component="ul" aria-label="allowed paths" direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, p: 0, my: 1 }}>
        {allowed.map(g => {
          const drop = value.disallow.includes(g);
          return (
            <Chip component="li" key={g} size="small" label={g} variant={drop ? 'outlined' : 'filled'} color={drop ? 'error' : 'default'}
              sx={drop ? { textDecoration: 'line-through' } : undefined}
              aria-label={drop ? `${g}, to drop` : g}
              onDelete={() => onChange({ ...value, disallow: toggle(value.disallow, g) })} />
          );
        })}
        {value.allow.map(g => (
          <Chip component="li" key={`+${g}`} size="small" color="success" label={`+ ${g}`} aria-label={`${g}, to add`}
            onDelete={() => onChange({ ...value, allow: value.allow.filter(y => y !== g) })} />
        ))}
      </Stack>
      <Stack direction="row" spacing={1} alignItems="flex-start">
        <TextField size="small" fullWidth label="Allow a path" helperText="A glob from the repository root, such as docs/ui/exceptions.json"
          value={draft} onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <Button onClick={add} disabled={!safe(draft.trim())}>Add</Button>
      </Stack>
      {forbidden.length > 0 && (
        <>
          <Typography variant="subtitle2" component="h3" sx={{ mt: 2 }}>Forbidden paths</Typography>
          <Stack component="ul" aria-label="forbidden paths" direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, p: 0, my: 1 }}>
            {forbidden.map(g => {
              const drop = value.unforbid.includes(g);
              return (
                <Chip component="li" key={g} size="small" label={g} variant={drop ? 'outlined' : 'filled'} color={drop ? 'warning' : 'default'}
                  sx={drop ? { textDecoration: 'line-through' } : undefined}
                  aria-label={drop ? `${g}, to drop` : g}
                  onDelete={() => onChange({ ...value, unforbid: toggle(value.unforbid, g) })} />
              );
            })}
          </Stack>
        </>
      )}
      {stillForbidden.map(([g, f]) => (
        <Alert key={`${g} ${f}`} severity="warning" sx={{ mt: 1 }}>
          {`${g} is under the forbidden ${f}; the lane cannot be worked until ${f} is dropped from Forbidden paths.`}
        </Alert>
      ))}
    </Box>
  );
}
