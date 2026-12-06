import Box from '@mui/material/Box';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';

// A waiting state drawn as the outline of what it waits for (MUI Skeleton),
// in place of a spinner. The box is a progressbar named by label, so a test or
// a screen reader finds it as it found the spinner.
//
//   board    the summary tiles, then four columns of cards
//   rows     a table: a header and rows
//   block    one area (a graph, a form)
//   line     one line of text, for a run inside a dialog
export default function Loading({ label, variant = 'rows', rows = 5, sx }) {
  let body;
  if (variant === 'board') {
    body = (
      <>
        <Stack direction="row" spacing={2} sx={{ mb: 3, flexWrap: 'wrap', rowGap: 2 }}>
          {Array.from({ length: 7 }, (_, i) => <Skeleton key={i} variant="rounded" width={110} height={58} />)}
        </Stack>
        <Stack direction="row" spacing={2}>
          {Array.from({ length: 4 }, (_, c) => (
            <Box key={c} sx={{ flex: 1, minWidth: 200 }}>
              <Skeleton variant="text" width="50%" height={32} />
              {Array.from({ length: 3 - (c % 2) }, (_, i) => <Skeleton key={i} variant="rounded" height={120} sx={{ mt: 1 }} />)}
            </Box>
          ))}
        </Stack>
      </>
    );
  } else if (variant === 'block') {
    body = <Skeleton variant="rounded" height={320} />;
  } else if (variant === 'line') {
    body = <Skeleton variant="text" width="100%" height={28} />;
  } else {
    body = (
      <>
        <Skeleton variant="text" width="40%" height={32} />
        {Array.from({ length: rows }, (_, i) => <Skeleton key={i} variant="rounded" height={36} sx={{ mt: 1 }} />)}
      </>
    );
  }
  return (
    <Box role="progressbar" aria-label={label} aria-busy="true" sx={{ width: '100%', ...sx }}>
      {body}
    </Box>
  );
}
