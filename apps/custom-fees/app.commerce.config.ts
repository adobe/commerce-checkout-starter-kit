/*
Copyright 2026 Adobe. All rights reserved.
This file is licensed to you under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License. You may obtain a copy
of the License at http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under
the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
OF ANY KIND, either express or implied. See the License for the specific language
governing permissions and limitations under the License.
*/

import { defineConfig } from "@adobe/aio-commerce-lib-app/config";

export default defineConfig({
  metadata: {
    description:
      "Adobe Commerce checkout starter kit custom fee webhook action (out-of-process totals collector custom fees).",
    displayName: "Checkout Custom Fees",
    id: "checkout-custom-fees",
    version: "1.0.0",
  },
  // Request only specific dot-path fields from `total` and `quote` so large carts do not
  // serialize the entire quote object and hit webhook payload limits. `shippingAssignment` is
  // requested in full because the sample rules inspect both line items and shipping details.
  webhooks: [
    {
      category: "modification",
      description:
        "Adds custom fee lines to the cart totals through the totals collector custom fees webhook (PaaS).",
      env: ["paas"],
      label: "Custom Fees (PaaS)",
      requireAdobeAuth: true,
      runtimeAction: "custom-fees/custom-fees",
      webhook: {
        batch_name: "totals_collector_fees",
        fallback_error_message:
          "We encountered an issue while calculating your fees. Please contact the store owner for further assistance.",
        fields: [
          { name: "total.base_subtotal" },
          { name: "quote.store_id" },
          { name: "quote.customer_group_id" },
          { name: "quote.coupon_code" },
          { name: "quote.base_currency_code" },
          { name: "shippingAssignment" },
        ],
        hook_name: "totals_collector_fees",
        method: "POST",
        soft_timeout: 1000,
        timeout: 30_000,
        webhook_method:
          "plugin.magento.out_of_process_totals_collector.api.get_total_modifications.custom_fees",
        webhook_type: "after",
      },
    },
    {
      category: "modification",
      description:
        "Adds custom fee lines to the cart totals through the totals collector custom fees webhook (SaaS).",
      env: ["saas"],
      label: "Custom Fees (SaaS)",
      requireAdobeAuth: true,
      runtimeAction: "custom-fees/custom-fees",
      webhook: {
        batch_name: "totals_collector_fees",
        fallback_error_message:
          "We encountered an issue while calculating your fees. Please contact the store owner for further assistance.",
        fields: [
          { name: "total.base_subtotal" },
          { name: "quote.store_id" },
          { name: "quote.customer_group_id" },
          { name: "quote.coupon_code" },
          { name: "quote.base_currency_code" },
          { name: "shippingAssignment" },
        ],
        hook_name: "totals_collector_fees",
        method: "POST",
        soft_timeout: 1000,
        timeout: 30_000,
        webhook_method:
          "plugin.out_of_process_totals_collector.api.get_total_modifications.custom_fees",
        webhook_type: "after",
      },
    },
  ],
});
