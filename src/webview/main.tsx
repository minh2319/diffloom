import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/fonts.css';
import './styles/jetbrains.css';

const container = document.getElementById('root');
if (container) {
  const surface = container.dataset.surface === 'sidebar' ? 'sidebar' : 'diff';
  createRoot(container).render(
    <StrictMode>
      <App surface={surface} />
    </StrictMode>,
  );
}
