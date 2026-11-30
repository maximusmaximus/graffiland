import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { installChunkSkewReloadGuard } from './utils/chunkSkewGuard.js';
import './styles.css';

installChunkSkewReloadGuard();

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
