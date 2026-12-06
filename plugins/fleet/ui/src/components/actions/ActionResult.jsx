import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

// One run's result, as U2.1's runner answers it. A cycle with a report shows
// its outcome; a run with no report shows its output and its stderr tail. The
// exit code is always shown. A report's refusals (relaunch, coordinate, lane:
// "refused, nothing written") are shown as the reason the action did nothing.

function Tail({ label, text }) {
  if (!text) return null;
  return (
    <>
      <Typography variant="subtitle2" sx={{ mt: 1 }}>{label}</Typography>
      <Box component="pre" sx={{ m: 0, p: 1, bgcolor: 'action.hover', borderRadius: 1, maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12 }}>
        {text}
      </Box>
    </>
  );
}

export default function ActionResult({ result }) {
  const report = result.report && typeof result.report === 'object' ? result.report : null;
  const outcome = report && typeof report.outcome === 'string' ? report.outcome : null;
  const alarms = report && Array.isArray(report.alarms) ? report.alarms : [];
  const refusals = report && Array.isArray(report.refusals) ? report.refusals.filter(r => typeof r === 'string') : [];
  return (
    <Box component="section" aria-label="Result">
      {outcome && <Typography variant="h6" component="p">{`Outcome: ${outcome.toUpperCase()}`}</Typography>}
      {result.cycleId && <Typography variant="body2">{`Cycle ${result.cycleId}`}</Typography>}
      <Typography variant="body2" color={result.exit === 0 ? 'text.primary' : 'error'}>
        {result.exit === null ? `No exit code: killed by ${result.signal || 'a signal'}` : `Exit code ${result.exit}`}
      </Typography>
      {alarms.length > 0 && (
        <Typography variant="body2">{`Alarms: ${alarms.map(a => (a.issue === undefined || a.issue === null ? a.code : `${a.code} #${a.issue}`)).join(', ')}`}</Typography>
      )}
      {refusals.map(r => <Alert key={r} severity="error" sx={{ mt: 1 }}>{`Refused, nothing written: ${r}`}</Alert>)}
      {result.timedOut && <Alert severity="warning" sx={{ mt: 1 }}>The run passed maxCycleMinutes and was killed.</Alert>}
      {result.truncated && <Alert severity="warning" sx={{ mt: 1 }}>The output passed 1 MB and was cut.</Alert>}
      {result.logError && <Alert severity="warning" sx={{ mt: 1 }}>{`Not logged: ${result.logError}`}</Alert>}
      {!report && <Tail label="Output (tail)" text={result.stdoutTail} />}
      {(!report || result.exit !== 0) && <Tail label="stderr (tail)" text={result.stderrTail} />}
    </Box>
  );
}
