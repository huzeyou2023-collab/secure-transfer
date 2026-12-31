import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { LiquidLensDefs } from './components/LiquidLensDefs';
import 'bootstrap/dist/css/bootstrap.min.css';
import './styles.css';
import './glass-unified.css';
import './refine-7108.css';
import './refine-7111.css';
import './refine-7112.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <>
      <LiquidLensDefs />
      <App />
    </>
  </React.StrictMode>
);
