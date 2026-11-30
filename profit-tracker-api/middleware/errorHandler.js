// Central error handler.
// A 4xx error was thrown on purpose with a message meant for the person (for
// example "Quantity purchased cannot be lower than units sold"), so it is shown
// as-is. Anything else is an unexpected failure: in production its raw message
// stays hidden behind "Internal Server Error".
function publicErrorMessage(err, isProd) {
  const status = err?.status || 500;
  if (status >= 400 && status < 500 && err?.message) return err.message;
  return isProd ? 'Internal Server Error' : (err?.message || 'Internal Server Error');
}

// reportError (services/errorReports.recordServerError) saves 5xx failures and
// posts them to Discord; it never throws and isn't waited on.
const createErrorHandler = ({ isProd, monitoring, reportError }) =>
  // eslint-disable-next-line no-unused-vars
  (err, req, res, next) => {
    console.error(err);
    monitoring?.captureException(err, {
      request: {
        method: req.method,
        path: req.path,
        userId: req.user?.id,
      },
    });
    if ((err?.status || 500) >= 500) reportError?.(err, req);
    res.status(err?.status || 500).json({ error: publicErrorMessage(err, isProd) });
  };

module.exports = { createErrorHandler, publicErrorMessage };
