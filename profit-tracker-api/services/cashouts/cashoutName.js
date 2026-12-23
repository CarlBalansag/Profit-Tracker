// One name for a cashout everywhere: the user's own name for the connection,
// else the cashout's proper name ("ElectronicsBuyer"), never the bare provider
// id ("eb"). Takes a database row (display_name) or service.js's safe shape
// (displayName).
const { ADAPTERS } = require('./registry');

function cashoutName(connection) {
  if (!connection) return null;
  const adapter = ADAPTERS[connection.provider];
  return connection.displayName || connection.display_name || adapter?.settingsName || adapter?.name || connection.provider || null;
}

module.exports = { cashoutName };
