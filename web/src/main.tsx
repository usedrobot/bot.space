import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './colors.css';
import './styles.css';
import { initTheme } from './theme';
import { initBubbles } from './bubbles';

initTheme();
initBubbles();

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
