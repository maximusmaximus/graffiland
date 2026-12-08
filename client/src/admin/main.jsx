import React from 'react';
import { createRoot } from 'react-dom/client';
import './admin.css';
import AdminPortalApp from './AdminPortalApp.jsx';

const rootEl = document.getElementById('admin-root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <AdminPortalApp />
    </React.StrictMode>
  );
}
