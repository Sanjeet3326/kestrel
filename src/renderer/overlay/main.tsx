import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Overlay } from './Overlay';
import { installErrorLogging } from '../lib/logging';
import '../overlay.css';

installErrorLogging('overlay');
createRoot(document.getElementById('root')!).render(<StrictMode><Overlay /></StrictMode>);
