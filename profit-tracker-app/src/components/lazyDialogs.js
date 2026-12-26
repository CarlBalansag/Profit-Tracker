import { lazyDialog } from '../utils/lazyDialog';

// Dialogs the app shell can open from any page, loaded after the first screen.
// The cash-out questions (PendingCashoutCommit) are left out on purpose: they
// come up once, after a save, so they must not depend on another download.
export const TransactionDetailDialog = lazyDialog(() => import('./TransactionDetailModal'));
export const VersionHistoryDialog = lazyDialog(() => import('./VersionHistoryModal'));
export const TourOverlay = lazyDialog(() => import('./Tutorial/SpotlightOverlay'));

export const SHELL_DIALOGS = [TransactionDetailDialog, VersionHistoryDialog, TourOverlay];
