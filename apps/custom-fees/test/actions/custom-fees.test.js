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

import { describe, expect, test } from "vitest";

import { main } from "../../src/commerce-extensibility-1/actions/custom-fees/index.js";

const SMALL_ORDER_FEE = {
  base_fee: 5,
  code: "small_order_fee",
  label: "Small Order Fee",
};
const HANDLING_FEE = {
  base_fee: 4.5,
  code: "handling_fee",
  label: "Handling Fee",
};
const HEAVY_SHIPMENT_FEE = {
  base_fee: 12,
  code: "heavy_shipment_fee",
  label: "Heavy Shipment Surcharge",
};
const REMOTE_AREA_FEE = {
  base_fee: 8,
  code: "remote_area_fee",
  label: "Remote Area Surcharge",
};
const INTERNATIONAL_HANDLING_FEE = {
  base_fee: 15,
  code: "international_handling_fee",
  label: "International Handling Fee",
};
const EXPEDITED_PROCESSING_FEE = {
  base_fee: 7.5,
  code: "expedited_processing_fee",
  label: "Expedited Processing Fee",
};

function run(payload = {}) {
  return main({
    ENABLE_TELEMETRY: true,
    quote: {
      base_currency_code: "USD",
      coupon_code: null,
      customer_group_id: 1,
      store_id: 1,
    },
    shippingAssignment: {
      items: [
        {
          is_virtual: 0,
          item_id: 1,
          product_type: "simple",
          qty: 1,
          sku: "SIMPLE-TEE",
          weight: 1,
        },
      ],
      shipping: {
        address: {
          country_id: "US",
          region: "Texas",
        },
        method: "flatrate_flatrate",
      },
    },
    ...payload,
  });
}

describe("custom-fees", () => {
  test.each([
    [49.99, [SMALL_ORDER_FEE, HANDLING_FEE]],
    [50, [HANDLING_FEE]],
    [99.99, [HANDLING_FEE]],
    ["49.9900", [SMALL_ORDER_FEE, HANDLING_FEE]],
  ])("replaces result/fees for base subtotal %s", async (subtotal, fees) => {
    const result = await run({ total: { base_subtotal: subtotal } });

    expect(result.statusCode).toBe(200);
    expect(result.body).toEqual({
      op: "replace",
      path: "result/fees",
      value: fees,
    });
  });

  test("returns success without fees from a base subtotal of 100", async () => {
    const result = await run({ total: { base_subtotal: 100 } });

    expect(result.body).toEqual({ op: "success" });
  });

  test("uses the base subtotal, not the store currency subtotal", async () => {
    const result = await run({
      total: { base_subtotal: 60, subtotal: 40 },
    });

    expect(result.body.value).toEqual([HANDLING_FEE]);
  });

  test("exempts wholesale customers from order threshold fees", async () => {
    const result = await run({
      quote: {
        base_currency_code: "USD",
        coupon_code: null,
        customer_group_id: 2,
        store_id: 1,
      },
      total: { base_subtotal: 30 },
    });

    expect(result.body).toEqual({ op: "success" });
  });

  test("waives handling fee when the WAIVEFEE coupon is applied", async () => {
    const result = await run({
      quote: {
        base_currency_code: "USD",
        coupon_code: "waivefee",
        customer_group_id: 1,
        store_id: 1,
      },
      total: { base_subtotal: 40 },
    });

    expect(result.body.value).toEqual([SMALL_ORDER_FEE]);
  });

  test("adds a heavy shipment surcharge when shippable weight reaches 20", async () => {
    const result = await run({
      shippingAssignment: {
        items: [
          {
            is_virtual: 0,
            item_id: 1,
            product_type: "simple",
            qty: 2,
            sku: "DUMBBELL-10",
            weight: 10,
          },
        ],
        shipping: {
          address: { country_id: "US", region: "Texas" },
          method: "flatrate_flatrate",
        },
      },
      total: { base_subtotal: 120 },
    });

    expect(result.body.value).toEqual([HEAVY_SHIPMENT_FEE]);
  });

  test("ignores child lines and virtual items when calculating weight and handling fees", async () => {
    const result = await run({
      shippingAssignment: {
        items: [
          {
            is_virtual: 1,
            item_id: 1,
            product_type: "virtual",
            qty: 5,
            sku: "MEMBERSHIP-FRAGILE",
            weight: 30,
          },
          {
            is_virtual: 0,
            item_id: 2,
            product_type: "downloadable",
            qty: 2,
            sku: "GUIDE-HAZMAT",
            weight: 15,
          },
          {
            is_virtual: 0,
            item_id: 3,
            parent_item_id: 1,
            product_type: "simple",
            qty: 4,
            sku: "CHILD-FRAGILE",
            weight: 10,
          },
        ],
        shipping: {
          address: { country_id: "CA", region: "Ontario" },
          method: "fedex_PRIORITY_OVERNIGHT",
        },
      },
      total: { base_subtotal: 150 },
    });

    expect(result.body).toEqual({ op: "success" });
  });

  test("calculates a per-unit special handling fee for fragile and hazmat SKUs", async () => {
    const result = await run({
      shippingAssignment: {
        items: [
          {
            is_virtual: 0,
            item_id: 1,
            product_type: "simple",
            qty: 2,
            sku: "GLASS-VASE-FRAGILE",
            weight: 2,
          },
          {
            is_virtual: 0,
            item_id: 2,
            product_type: "simple",
            qty: 1,
            sku: "BATTERY-PACK-HAZMAT",
            weight: 1,
          },
        ],
        shipping: {
          address: { country_id: "US", region: "Texas" },
          method: "flatrate_flatrate",
        },
      },
      total: { base_subtotal: 120 },
    });

    expect(result.body.value).toEqual([
      {
        base_fee: 7.5,
        code: "special_handling_fee",
        label: "Special Handling Fee",
      },
    ]);
  });

  test.each([
    ["US", "Alaska", "flatrate_flatrate", [REMOTE_AREA_FEE]],
    ["US", "HI", "flatrate_flatrate", [REMOTE_AREA_FEE]],
    ["CA", "Ontario", "flatrate_flatrate", [INTERNATIONAL_HANDLING_FEE]],
    [
      "US",
      "California",
      "fedex_PRIORITY_OVERNIGHT",
      [EXPEDITED_PROCESSING_FEE],
    ],
    [
      "GB",
      "",
      "ups_express",
      [INTERNATIONAL_HANDLING_FEE, EXPEDITED_PROCESSING_FEE],
    ],
  ])(
    "adds destination and shipping method fees for %s / %s / %s",
    async (countryId, region, method, expectedFees) => {
      const result = await run({
        shippingAssignment: {
          items: [
            {
              is_virtual: 0,
              item_id: 1,
              product_type: "simple",
              qty: 1,
              sku: "STANDARD-ITEM",
              weight: 2,
            },
          ],
          shipping: {
            address: { country_id: countryId, region },
            method,
          },
        },
        total: { base_subtotal: 120 },
      });

      expect(result.body.value).toEqual(expectedFees);
    },
  );

  test("combines multiple applicable fees in one replace response", async () => {
    const result = await run({
      shippingAssignment: {
        items: [
          {
            is_virtual: 0,
            item_id: 1,
            product_type: "simple",
            qty: 2,
            sku: "MIRROR-FRAGILE",
            weight: 12,
          },
        ],
        shipping: {
          address: { country_id: "US", region: "Hawaii" },
          method: "ups_express",
        },
      },
      total: { base_subtotal: 45 },
    });

    expect(result.body.value).toEqual([
      SMALL_ORDER_FEE,
      HANDLING_FEE,
      REMOTE_AREA_FEE,
      EXPEDITED_PROCESSING_FEE,
      HEAVY_SHIPMENT_FEE,
      {
        base_fee: 5,
        code: "special_handling_fee",
        label: "Special Handling Fee",
      },
    ]);
  });

  test("handles missing quote and shippingAssignment gracefully", async () => {
    const result = await main({
      ENABLE_TELEMETRY: true,
      total: { base_subtotal: 100 },
    });

    expect(result.body).toEqual({ op: "success" });
  });

  test.each([
    ["missing total", undefined],
    ["missing base_subtotal", {}],
    ["null base_subtotal", { base_subtotal: null }],
    ["empty base_subtotal", { base_subtotal: "" }],
    ["non-numeric base_subtotal", { base_subtotal: "not-a-number" }],
  ])("returns an exception operation for %s", async (_label, total) => {
    const result = await run({ total });

    expect(result.body.op).toBe("exception");
  });
});
