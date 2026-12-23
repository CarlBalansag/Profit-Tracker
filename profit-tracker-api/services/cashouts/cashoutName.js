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

// Whether a loose name ("eb", "electronics", the user's own name for it) means
// this connection: part of any name it goes by, in any case.
function cashoutMatches(connection, query) {
  const term = String(query || '').trim().toLowerCase();
  if (!connection || !term) return false;
  return [connection.displayName, connection.display_name, connection.provider, cashoutName(connection)]
    .some((name) => name && String(name).toLowerCase().includes(term));
}

module.exports = { cashoutName, cashoutMatches };
