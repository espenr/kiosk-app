import { render } from 'preact';
import App from './App';
import { AppContextProvider } from './contexts/AppContextProvider';
import { checkVersionAndClearCache } from './utils/versionBootstrap';
import { ErrorBoundary } from './components/ErrorBoundary';
import { setupGlobalErrorHandlers } from './utils/errorRecovery';
import '@fontsource-variable/roboto/wght.css';
import './index.css';

/**
 * Bootstrap application with version check
 * Clears localStorage if version changed to ensure clean start
 */
async function bootstrap() {
  // Setup global error handlers
  setupGlobalErrorHandlers();

  // Check version and clear cache if needed (before mounting React)
  await checkVersionAndClearCache();

  // Get root element
  const rootElement = document.getElementById('root');

  if (!rootElement) {
    throw new Error('Root element not found in the DOM');
  }

  // Mount the application (Preact; StrictMode is a no-op Fragment in preact/compat)
  render(
    <ErrorBoundary>
      <AppContextProvider>
        <App />
      </AppContextProvider>
    </ErrorBoundary>,
    rootElement
  );
}

// Start the application
bootstrap();

