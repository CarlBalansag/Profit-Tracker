# Carrier handoff: one box, two tracking numbers

Status: approved in chat 2026-12-22.

**Why.** Some labels (FedEx SmartPost / Ground Economy, DHL eCommerce) print two
numbers: the first carrier takes the box part of the way, then USPS delivers it.
Entering the second number as "another box" makes the sale wait for two
packages, and USPS often refuses lookups on labels someone else made, so the
sale can stay Outbound forever.

**What it does**
- Any box of a sale can hold a second number, for the carrier that finishes the
  trip. "Changes carrier?" opens the field in Record Sale, Edit Transaction,
  Shipping and Statuses.
- The box shows as two steps: FedEx, then USPS, each with its last known status.
- The first carrier is checked first. The second is checked once the first shows
  the box moving (or can't be checked), until the box is delivered.
- Delivered = either carrier confirms the final delivery. "Delivered to USPS" /
  "post office" from the first carrier is only the handoff.
- A second carrier that refuses or fails never blocks the sale: the first
  carrier's updates still count, and the number links to the carrier's page.
- P4D/LA received items, Change all by tracking number and Transactions search
  find the sale by either number.
- Numbers pasted with spaces are recognised, and saved without them.
- AI assistants can set the first box's second number.

**Not doing:** purchases; more than two carriers; finding the second number
automatically (FedEx's answer for a real SmartPost label did not contain it);
matching store emails by the second number.

**Approaches**
1. *A second number on each box (picked).* Fits how the label works; one new column.
2. *Two boxes with a "same package" flag.* Every box count and list would need the exception.
3. *Save only the USPS number.* No work, but loses FedEx and often gets no updates.

**Checked for real:** FedEx answers for a SmartPost number (service SMART_POST).
That label had only "Shipment information sent to FedEx", so FedEx's wording at
the handoff is not known yet. That is why the second carrier is asked as soon as
the first shows movement, not when a particular handoff phrase appears.

**Stored as** `Sales.handoff_tracking_numbers String[]`, in box order (slot 0 =
`tracking_number`, slot n = `extra_tracking_numbers[n-1]`), `""` for a box
without one, `[]` when none. Each number's last check goes in the existing
`extra_tracking_info`, keyed by number.
