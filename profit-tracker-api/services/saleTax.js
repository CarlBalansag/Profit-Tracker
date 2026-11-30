// Tax fields for a NEW sale. A sale to a platform marked "Tax Exempt Place"
// (Settings > Cashouts) is a resale: not taxable, customer exempt, type Resale.
// That applies only when the caller didn't set the tax boxes itself, so a form
// where the user changed them keeps their choice.
const isTrue = (v) => v === true || v === 'true';

function saleTaxFields(platform, { taxable, customer_tax_exempt, exemption_type } = {}) {
  if (platform && platform.tax_exempt_place && taxable === undefined && customer_tax_exempt === undefined) {
    return { taxable: false, customer_tax_exempt: true, exemption_type: exemption_type || 'Resale' };
  }
  return {
    taxable: taxable !== undefined ? isTrue(taxable) : true,
    customer_tax_exempt: isTrue(customer_tax_exempt),
    exemption_type: exemption_type || null,
  };
}

module.exports = { saleTaxFields };
