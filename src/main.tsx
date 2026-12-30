import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { StudioErrorBoundary } from './ui/ErrorBoundary';
import { installBrowserGuards } from './ui/browser-guards';

// Desktop-shell guards: suppress the WebView's native right-click menu and
// native text selection everywhere except editable fields. Applies to both
// surfaces (Start Center + editor) and every dialog, before anything mounts.
installBrowserGuards(document, { blockDevTools: import.meta.env.PROD });

const container = document.getElementById('root');
if (container === null) throw new Error('Missing #root element');

createRoot(container).render(
  <StrictMode>
    <StudioErrorBoundary>
      <App />
    </StudioErrorBoundary>
  </StrictMode>,
);
