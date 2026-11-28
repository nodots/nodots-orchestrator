import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import CssBaseline from '@mui/material/CssBaseline';
import Typography from '@mui/material/Typography';
import { ThemeProvider, createTheme } from '@mui/material/styles';

export const theme = createTheme();

export function App() {
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <Typography variant="h4" component="h1">
        Fleet
      </Typography>
    </ThemeProvider>
  );
}

const container = document.getElementById('root');
if (!container) {
  throw new Error('fleet ui: index.html has no #root element to mount into');
}
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
