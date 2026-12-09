import '@excalidraw/excalidraw/index.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';

const mount = document.getElementById('root');
if (mount !== null) createRoot(mount).render(<App />);
