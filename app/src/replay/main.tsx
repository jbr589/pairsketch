import '@excalidraw/excalidraw/index.css';
import './replay.css';
import { createRoot } from 'react-dom/client';
import { Replay } from './Replay';

const mount = document.getElementById('root');
if (mount !== null) createRoot(mount).render(<Replay />);
