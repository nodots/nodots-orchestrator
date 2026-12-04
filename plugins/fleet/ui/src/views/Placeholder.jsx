import Typography from '@mui/material/Typography';

// The stand-in for a view whose package has not landed yet.
export function placeholder(label) {
  function PlaceholderView() {
    return (
      <>
        <Typography variant="h5" component="h2" sx={{ mb: 2 }}>{label}</Typography>
        <Typography color="text.secondary">{`The ${label} view is not built yet.`}</Typography>
      </>
    );
  }
  PlaceholderView.displayName = `Placeholder(${label})`;
  return PlaceholderView;
}
