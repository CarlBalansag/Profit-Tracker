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

const createErrorHandler = ({ isProd, monitoring }) =>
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
    res.status(err?.status || 500).json({ error: publicErrorMessage(err, isProd) });
  };

module.exports = { createErrorHandler, publicErrorMessage };
