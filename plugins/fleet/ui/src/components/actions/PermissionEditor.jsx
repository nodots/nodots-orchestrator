import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';

// The rules to add to a target's workerAllow, in the Allow dialog: each a
// chip (delete drops it); a typed command becomes Bash(<command> *).
export const RULE = /^[A-Za-z][A-Za-z0-9_]*(\([^()\n]+\))?$/;
const ruleOf = text => {
  const t = text.trim();
  if (RULE.test(t)) return t;
  return /^[a-z][\w.-]*( [a-z][\w.-]*)*$/i.test(t) ? `Bash(${t} *)` : null;
};

export default function PermissionEditor({ repo, value, onChange }) {
  const [draft, setDraft] = useState('');
  const rule = ruleOf(draft);
  const add = () => { if (rule && !value.includes(rule)) onChange([...value, rule]); setDraft(''); };
  return (
    <Box sx={{ mt: 2 }}>
      <Typography variant="subtitle2" component="h3">{`Commands workers of ${repo} may run`}</Typography>
      <Stack component="ul" aria-label="rules to allow" direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, p: 0, my: 1 }}>
        {value.map(r => <Chip component="li" key={r} size="small" color="success" label={r} onDelete={() => onChange(value.filter(x => x !== r))} />)}
      </Stack>
      <Stack direction="row" spacing={1} alignItems="flex-start">
        <TextField size="small" fullWidth label="Allow a command" helperText="A command, such as docker compose, or a rule, such as Bash(gh run download *)"
          value={draft} onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <Button onClick={add} disabled={!rule}>Add</Button>
      </Stack>
    </Box>
  );
}
