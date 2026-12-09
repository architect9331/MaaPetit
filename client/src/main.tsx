import React from 'react';
import ReactDOM from 'react-dom/client';
import { Provider as TooltipProvider } from '@radix-ui/react-tooltip';
import '@fontsource-variable/noto-sans-sc';
import App from './App';
import { installAutoTruncateTitle } from './utils/autoTruncateTitle';
import './i18n';
import './index.css';
import './maapetit.css';

installAutoTruncateTitle();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <TooltipProvider delayDuration={300}>
      <App />
    </TooltipProvider>
  </React.StrictMode>,
);
