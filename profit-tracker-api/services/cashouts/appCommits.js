// Cashouts whose committing from the app is paused. EB is paused until its
// rework (the user's call, 2026-12-05): Log Purchase only records the purchase
// and sale, adding tracking asks nothing, a pending purchase can only be
// marked committed (after committing on the cashout's own site), and To-Do
// stops asking to commit. The commit code itself stays for the rework.
//
// A Set so tests of the commit flows can resume a provider (PAUSED_PROVIDERS.delete).
const PAUSED_PROVIDERS = new Set(['eb']);

const appCommitsPaused = (provider) => PAUSED_PROVIDERS.has(provider);

module.exports = { PAUSED_PROVIDERS, appCommitsPaused };
