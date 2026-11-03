import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installErrorLogging } from './lib/logging';
import './app.css';

installErrorLogging('app');
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
