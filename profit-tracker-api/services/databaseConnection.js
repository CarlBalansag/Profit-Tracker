// Neon stops the database when nothing uses it, and the first connection after
// that waits for it to start. That can take longer than Prisma's own 5-second
// limit, which failed the request with P1001 ("Can't reach database server").
const CONNECT_TIMEOUT_SECONDS = 15;
// How long a query may wait for a free connection (Prisma's own limit is 10).
// Longer than the connect wait, so queries queued behind it don't give up first.
const POOL_TIMEOUT_SECONDS = 20;

// Adds both waits to a Postgres URL. One already set in the URL wins.
function withConnectTimeout(url) {
  if (!url) return url;
  const options = { connect_timeout: CONNECT_TIMEOUT_SECONDS, pool_timeout: POOL_TIMEOUT_SECONDS };
  return Object.entries(options).reduce((result, [name, seconds]) => (
    new RegExp(`[?&]${name}=`).test(result) ? result : `${result}${result.includes('?') ? '&' : '?'}${name}=${seconds}`
  ), url);
}

module.exports = { CONNECT_TIMEOUT_SECONDS, withConnectTimeout };
