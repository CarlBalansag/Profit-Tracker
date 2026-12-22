'use strict';

// Kept in sync with the client-side chip detector in
// profit-tracker-app/src/utils/carrier.js — this copy is the source of truth for
// which carrier's API gets called.
function detectCarrier(trackingNumber) {
  if (!trackingNumber) return null;
  // Labels print the number in groups; spaces never decide the carrier.
  const tn = trackingNumber.replace(/\s+/g, '');
  if (/^TBA[0-9]+$/i.test(tn)) return 'Amazon';
  if (/^1Z[0-9A-Z]{16}$/i.test(tn)) return 'UPS';
  // USPS's numeric prefixes are checked before FedEx's generic digit-count
  // rule below, since e.g. a 22-digit "94..." number matches both patterns.
  if (/^(94|93|92|95)[0-9]{18,20}$/.test(tn)) return 'USPS';
  if (/^(70|14|23|03)[0-9]{14}$/.test(tn)) return 'USPS';
  if (/^[A-Z]{2}[0-9]{9}[A-Z]{2}$/.test(tn)) return 'USPS';
  if (/^[0-9]{12}$/.test(tn) || /^[0-9]{15}$/.test(tn) || /^[0-9]{20}$/.test(tn) || /^[0-9]{22}$/.test(tn)) return 'FedEx';
  if (/^JD[0-9A-Z]+$/i.test(tn)) return 'DHL';
  if (/^[0-9]{10}$/.test(tn)) return 'DHL';
  if (/^C[0-9]{14}$/.test(tn)) return 'OnTrac';
  return null;
}

// A carrier's update that is about the post office taking the box over.
const toPostOffice = (description) => /usps|postal|post office/i.test(description || '');

module.exports = { detectCarrier, toPostOffice };
