# Checkout Custom Fees

Starter app scaffolding for the out-of-process `custom-fees` webhook action, which adds custom fee
lines to the cart totals, built as an independent Adobe Commerce App Management app.

## Sample rules and payload fields

The webhook subscription in `app.commerce.config.ts` selects specific dot-path fields from `total`
and `quote` (`total.base_subtotal`, `quote.store_id`, `quote.customer_group_id`,
`quote.coupon_code`, `quote.base_currency_code`) rather than the entire `quote` object, which keeps
webhook payloads small on large carts. It sends `shippingAssignment` in full so the sample rules in
`src/commerce-extensibility-1/lib/fee-rules.js` can inspect line items, destination addresses, and
shipping methods:

- Order threshold fees: adds a $5.00 `small_order_fee` under $50 and a $4.50 `handling_fee` under
  $100 in base currency, with exemptions for wholesale customers (`customer_group_id` 2) and the
  `WAIVEFEE` coupon code.
- Heavy shipment surcharge: adds a $12.00 `heavy_shipment_fee` when total shippable weight reaches
  20, skipping virtual and downloadable items.
- Special handling fee: adds $2.50 per unit (`special_handling_fee`) for physical SKUs matching
  `FRAGILE` or `HAZMAT`.
- Destination and expedited surcharges: adds $15.00 (`international_handling_fee`) outside `US`,
  $8.00 (`remote_area_fee`) for Alaska or Hawaii, and $7.50 (`expedited_processing_fee`) for
  express or overnight shipping methods.

See [Custom fees use cases](https://developer.adobe.com/commerce/extensibility/starter-kit/checkout/totals-collector-fees)
for the business context, and the [App Management docs](https://developer.adobe.com/commerce/extensibility/app-management/)
for install, build/deploy, and association.
