// Why a carrier check came back without a status (tracking_info.reason).
// Shared by the Shipping status column and each extra box of a sale.
export const NOT_TRACKABLE_MESSAGE = {
  not_configured: 'Carrier API not set up',
  restricted: 'Carrier restricts this number',
  unrecognized: 'Unrecognized carrier format',
  rate_limited: 'Carrier is busy — try again later',
  error: 'Check failed — try again',
};

// One short line for what a box's last check said.
export function trackingResultText(info) {
  if (!info) return 'Not checked yet';
  if (info.trackable) return info.status || 'Unknown';
  return NOT_TRACKABLE_MESSAGE[info.reason] || 'Unavailable';
}
