// App errors go to the API, which saves them and tells the owner on Discord
// (utils/errorReporter.js). Sentry is not configured.
import { installErrorReporting, reportClientError } from './utils/errorReporter';

installErrorReporting();

// A crash caught by ErrorBoundary.
export const captureException = (error, context = {}) => {
  const componentStack = context?.react?.componentStack;
  reportClientError({
    kind: 'crash',
    message: error?.message ? `${error.name || 'Error'}: ${error.message}` : String(error),
    stack: [error?.stack, componentStack && `Component stack:${componentStack}`].filter(Boolean).join('\n'),
  });
};
