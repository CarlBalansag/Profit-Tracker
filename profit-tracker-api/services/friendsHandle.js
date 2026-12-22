// Friends usernames ("handles"): 3 to 20 lowercase letters, numbers, dots or
// underscores, no dot at either end, unique, and not one of the names below.
// People type them with or without the @; they are stored lowercase.

const HANDLE_RE = /^[a-z0-9._]{3,20}$/;

const HANDLE_MESSAGES = Object.freeze({
  shape: 'Use 3 to 20 letters, numbers, dots or underscores.',
  dot: "A username can't start or end with a dot.",
  taken: 'That username is taken.',
});

// Names nobody can pick. They report "taken" so the list isn't revealed.
const RESERVED_HANDLES = new Set([
  'admin', 'administrator', 'support', 'help', 'profittracker', 'profit', 'tracker',
  'friends', 'friend', 'invite', 'join', 'preview', 'me', 'settings', 'root',
  'system', 'official', 'staff', 'mod', 'moderator', 'null', 'undefined',
]);

function normalizeHandle(input) {
  return String(input ?? '').trim().replace(/^@/, '').toLowerCase();
}

// Takes a handle already passed through normalizeHandle. Returns the message
// to show, or null when the handle may be used (if nobody else has it).
function handleProblem(handle) {
  if (RESERVED_HANDLES.has(handle)) return HANDLE_MESSAGES.taken;
  if (!HANDLE_RE.test(handle)) return HANDLE_MESSAGES.shape;
  if (handle.startsWith('.') || handle.endsWith('.')) return HANDLE_MESSAGES.dot;
  return null;
}

module.exports = { HANDLE_RE, HANDLE_MESSAGES, RESERVED_HANDLES, normalizeHandle, handleProblem };
