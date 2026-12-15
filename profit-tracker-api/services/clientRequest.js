// One save per tap. A create sent with a request_id (the app makes one per
// form fill) stores what it answered; the same request sent again -- a double
// tap, a retry after the reply was lost, two at once -- gets that answer back
// instead of saving a second record. Without a request_id nothing changes.
const { z } = require('zod');

const requestIdSchema = z.string().uuid('request_id must be a UUID').optional();

// A Log Purchase claim older than this was cut off (the server stopped mid
// request) and no longer blocks a retry.
const STALE_CLAIM_MS = 2 * 60 * 1000;

const fail = (status, message) => Object.assign(new Error(message), { status });
const keyOf = (userId, requestId) => ({ user_id_request_id: { user_id: userId, request_id: requestId } });
// What is stored is exactly what res.json sends.
const plain = (value) => JSON.parse(JSON.stringify(value ?? null));
const isUniqueViolation = (err) => err?.code === 'P2002';

// 400 for a request_id that is not a UUID; undefined when none was sent.
function parseRequestId(value) {
  const parsed = requestIdSchema.safeParse(value === null ? undefined : value);
  if (!parsed.success) throw fail(400, 'request_id must be a UUID');
  return parsed.data;
}

// The stored answer of a finished request, or a 409 while it is still running.
function stored(row, kind) {
  if (row.kind !== kind) throw fail(409, 'This request was already used for something else.');
  if (row.result == null) throw fail(409, 'This purchase is still being saved. Wait a moment, then check before saving it again.');
  return { result: row.result, repeated: true };
}

/**
 * Inside one transaction: the answer already stored for this request, or run
 * `work` and store its answer in the same transaction (so a failed save stores
 * nothing and the retry runs again). -> { result, repeated }
 */
async function once(tx, userId, requestId, kind, work) {
  if (!requestId) return { result: await work(), repeated: false };
  const found = await tx.clientRequest.findUnique({ where: keyOf(userId, requestId) });
  if (found) return stored(found, kind);
  const result = await work();
  await tx.clientRequest.create({ data: { user_id: userId, request_id: requestId, kind, result: plain(result) } });
  return { result, repeated: false };
}

/**
 * once() in its own transaction. Two copies sent at the same moment both pass
 * the lookup, and the second one fails once the first is saved: on the unique
 * key, or earlier when the first took what it needed (a sale of the last
 * units in stock). Its transaction rolls back everything it saved, and it
 * answers with the first one's stored result.
 */
async function runOnce(prisma, userId, requestId, kind, work) {
  try {
    return await prisma.$transaction((tx) => once(tx, userId, requestId, kind, () => work(tx)));
  } catch (err) {
    if (!requestId) throw err;
    const row = await prisma.clientRequest.findUnique({ where: keyOf(userId, requestId) }).catch(() => null);
    if (!row) throw err;
    return stored(row, kind);
  }
}

/**
 * For work that can't sit in one transaction (Log Purchase talks to the
 * cashout before it writes): claim the request first, so a copy sent while it
 * runs gets a 409 instead of running it again; store the answer when done.
 * A failure frees the request so the retry runs.
 */
async function claimed(prisma, userId, requestId, kind, work) {
  if (!requestId) return { result: await work(), repeated: false };
  const where = keyOf(userId, requestId);
  const found = await prisma.clientRequest.findUnique({ where });
  if (found) {
    const cutOff = found.result == null && found.created_at && Date.now() - new Date(found.created_at).getTime() > STALE_CLAIM_MS;
    if (!cutOff) return stored(found, kind);
    await prisma.clientRequest.deleteMany({ where: { id: found.id } });
  }
  try {
    await prisma.clientRequest.create({ data: { user_id: userId, request_id: requestId, kind } });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const row = await prisma.clientRequest.findUnique({ where });
    if (!row) throw err;
    return stored(row, kind);
  }
  let result;
  try {
    result = await work();
  } catch (err) {
    await prisma.clientRequest.deleteMany({ where: { user_id: userId, request_id: requestId } }).catch(() => null);
    throw err;
  }
  await prisma.clientRequest.update({ where, data: { result: plain(result) } })
    .catch((err) => console.error('[client-request] storing the answer failed:', err?.code || err?.name));
  return { result, repeated: false };
}

module.exports = { parseRequestId, once, runOnce, claimed, requestIdSchema };
