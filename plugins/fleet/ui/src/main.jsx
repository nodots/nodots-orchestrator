import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// api.js moves the session token out of the address bar when it loads, before
// anything renders.
import './api.js';
import { CacheProvider } from '@emotion/react';
import App from './App.jsx';
import { createStyleCache } from './styleCache.js';

const container = document.getElementById('root');
if (!container) {
  throw new Error('fleet ui: index.html has no #root element to mount into');
}
const styleCache = createStyleCache(document);
createRoot(container).render(
  <StrictMode>
    <CacheProvider value={styleCache}>
      <App />
    </CacheProvider>
  </StrictMode>,
);
