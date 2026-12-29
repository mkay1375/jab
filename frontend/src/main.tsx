import {
  desktop,
  bindDesktopLinks,
  bindDesktopKeyboard,
} from './lib/desktop.ts';
import { request, post } from './lib/api.ts';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BoardApp } from './app.tsx';
import { TranscriptPage } from './components/transcript-page.tsx';
import { IconLibrary } from './components/icon.tsx';
import { readPreferences } from './lib/preferences.ts';
import {
  initializePreferences,
  useNativePreferences,
  setPreferenceErrorHandler,
} from '../../public/preferences.js';
import { reportPreferenceStatus } from './lib/preference-errors.ts';
import './styles.css';

setPreferenceErrorHandler(reportPreferenceStatus);
if (desktop) {
  bindDesktopLinks();
  bindDesktopKeyboard();
  useNativePreferences((body: unknown) =>
    request('/api/preferences', body === undefined ? undefined : post(body)),
  );
}
await initializePreferences();
document.documentElement.dataset.theme = readPreferences().theme;
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={client}>
      <IconLibrary />
      {/^\/chats\/[\w-]+$/.test(location.pathname) ? (
        <TranscriptPage />
      ) : (
        <BoardApp />
      )}
    </QueryClientProvider>
  </React.StrictMode>,
);
