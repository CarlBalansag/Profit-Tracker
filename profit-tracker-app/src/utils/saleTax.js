// The tax boxes a new sale starts with for a platform. A group marked
// "Tax Exempt Place" (Settings > Cashouts) is a resale: not taxable, customer
// exempt, type Resale. The user can still change the boxes afterward.
export const taxBoxesFor = (platform) => (platform?.tax_exempt_place
  ? { taxable: false, customer_tax_exempt: true, exemption_type: 'Resale' }
  : { taxable: true, customer_tax_exempt: false, exemption_type: '' });
