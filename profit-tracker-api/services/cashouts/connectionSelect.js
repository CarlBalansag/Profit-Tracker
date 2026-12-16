// Every CashoutConnection column but cached_deals. The saved deal list can be
// ~100 KB, and reading it on every connection lookup was most of the
// database's outgoing transfer. Read cached_deals only where it is used
// (fetchConnectionDeals after a restart).
const CONNECTION_FIELDS = {
  id: true, user_id: true, provider: true, display_name: true, encrypted_key: true, key_last4: true,
  status: true, platform_id: true, last_synced_at: true, last_error: true,
  received_checked_at: true, received_last_error: true, created_at: true, updated_at: true,
};

const CONNECTION_SELECT = { ...CONNECTION_FIELDS, platform: { select: { id: true, name: true } } };

// The connection on a commitment row: enough to name the cash-out. Never the
// key or the saved deals, so the rows can go to the browser as they are.
// Code that calls the cash-out reads the key with getConnection instead.
const CONNECTION_NAME_SELECT = { id: true, provider: true, display_name: true };

module.exports = { CONNECTION_FIELDS, CONNECTION_SELECT, CONNECTION_NAME_SELECT };
