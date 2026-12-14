import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AppErrorBoundary, checkWebGL2, UnsupportedScreen } from './components/StartupGuards';
import './index.css';

// WebGL2 が使えない環境では、地図の画面の代わりに案内を出す（真っ黒な画面や小さなエラーだけにしない）
const gl = checkWebGL2();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>{gl.ok ? <App /> : <UnsupportedScreen reason={gl.reason} />}</AppErrorBoundary>
  </StrictMode>,
);
