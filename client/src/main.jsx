import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { installChunkSkewReloadGuard } from './utils/chunkSkewGuard.js';
import { getOrCreateTelemetryAnonId, TELEMETRY_APP_VERSION } from './utils/clientTelemetry.js';
import { installExternalObservability } from './utils/externalObservability.js';
import './styles.css';

installChunkSkewReloadGuard();
installExternalObservability({
  appVersion: TELEMETRY_APP_VERSION,
  getDistinctId: getOrCreateTelemetryAnonId
});

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
