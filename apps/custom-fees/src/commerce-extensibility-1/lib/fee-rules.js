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

/**
 * Sample custom fee rules for the out-of-process totals collector custom fees webhook.
 * Every `base_fee` is returned in the quote's base currency; Commerce converts it to the store
 * currency before adding the fee line to the cart totals.
 */

const SMALL_ORDER_THRESHOLD = 50;
const HANDLING_THRESHOLD = 100;
const WHOLESALE_CUSTOMER_GROUP_ID = 2;
const FEE_WAIVER_COUPON = "WAIVEFEE";

const HEAVY_SHIPMENT_WEIGHT_THRESHOLD = 20;
const SPECIAL_HANDLING_UNIT_FEE = 2.5;

const DOMESTIC_COUNTRY_ID = "US";
const REMOTE_US_REGIONS = new Set(["ak", "alaska", "hi", "hawaii"]);

const SPECIAL_HANDLING_SKU_PATTERN = /fragile|hazmat/iu;
const EXPEDITED_METHOD_PATTERN = /express|overnight/iu;

function round2(value) {
  return Math.round(Number(value) * 100) / 100;
}

function toPositiveNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Parses `total.base_subtotal` as a finite number and throws if missing or invalid.
 *
 * @param {object} total
 * @returns {number}
 */
export function parseBaseSubtotal(total) {
  const raw = total?.base_subtotal;
  if (raw === undefined || raw === null || raw === "") {
    throw new TypeError("Missing total.base_subtotal in webhook payload");
  }
  const subtotal = Number(raw);
  if (!Number.isFinite(subtotal)) {
    throw new TypeError("Invalid total.base_subtotal in webhook payload");
  }
  return subtotal;
}

/**
 * Returns true when a quote item is virtual or downloadable and does not ship physically.
 *
 * @param {object} item
 * @returns {boolean}
 */
export function isVirtualItem(item) {
  const productType = normalizeText(item?.product_type).toLowerCase();
  if (productType === "virtual" || productType === "downloadable") {
    return true;
  }
  return item?.is_virtual === true || Number(item?.is_virtual) === 1;
}

function getTopLevelItems(shippingAssignment) {
  const items = Array.isArray(shippingAssignment?.items)
    ? shippingAssignment.items
    : [];
  // Skip child lines when parent/child pairs appear so qty and weight are not counted twice.
  return items.filter(
    (item) =>
      item &&
      typeof item === "object" &&
      (item.parent_item_id === undefined || item.parent_item_id === null),
  );
}

/**
 * Small-order and handling fees based on `total.base_subtotal`, with wholesale group and coupon
 * exemptions read from dot-path `quote` fields.
 *
 * @param {object} total
 * @param {object} [quote]
 * @returns {Array<{base_fee: number, code: string, label: string}>}
 */
export function evaluateOrderThresholdFees(total, quote = {}) {
  const subtotal = parseBaseSubtotal(total);
  if (Number(quote?.customer_group_id) === WHOLESALE_CUSTOMER_GROUP_ID) {
    return [];
  }

  const fees = [];
  if (subtotal < SMALL_ORDER_THRESHOLD) {
    fees.push({
      base_fee: 5,
      code: "small_order_fee",
      label: "Small Order Fee",
    });
  }

  const couponCode = normalizeText(quote?.coupon_code).toUpperCase();
  if (subtotal < HANDLING_THRESHOLD && couponCode !== FEE_WAIVER_COUPON) {
    fees.push({
      base_fee: 4.5,
      code: "handling_fee",
      label: "Handling Fee",
    });
  }

  return fees;
}

/**
 * Heavy shipment surcharge when total shippable weight reaches the threshold.
 *
 * @param {object} [shippingAssignment]
 * @returns {{base_fee: number, code: string, label: string} | null}
 */
export function evaluateHeavyShipmentFee(shippingAssignment) {
  const totalWeight = getTopLevelItems(shippingAssignment)
    .filter((item) => !isVirtualItem(item))
    .reduce(
      (sum, item) =>
        sum + toPositiveNumber(item.weight) * toPositiveNumber(item.qty),
      0,
    );

  if (totalWeight < HEAVY_SHIPMENT_WEIGHT_THRESHOLD) {
    return null;
  }

  return {
    base_fee: 12,
    code: "heavy_shipment_fee",
    label: "Heavy Shipment Surcharge",
  };
}

/**
 * Per-unit handling surcharge for fragile or hazardous items.
 * Sample rule uses SKU naming; production apps should look up product attributes or an external
 * catalog service instead.
 *
 * @param {object} [shippingAssignment]
 * @returns {{base_fee: number, code: string, label: string} | null}
 */
export function evaluateSpecialHandlingFee(shippingAssignment) {
  const specialQty = getTopLevelItems(shippingAssignment)
    .filter(
      (item) =>
        !isVirtualItem(item) &&
        SPECIAL_HANDLING_SKU_PATTERN.test(normalizeText(item.sku)),
    )
    .reduce((sum, item) => sum + toPositiveNumber(item.qty), 0);

  if (specialQty <= 0) {
    return null;
  }

  return {
    base_fee: round2(specialQty * SPECIAL_HANDLING_UNIT_FEE),
    code: "special_handling_fee",
    label: "Special Handling Fee",
  };
}

/**
 * Destination and shipping-method surcharges from `shippingAssignment.shipping`.
 * Skips destination fees when the cart contains only virtual items or has no address yet.
 *
 * @param {object} [shippingAssignment]
 * @returns {Array<{base_fee: number, code: string, label: string}>}
 */
export function evaluateDestinationFees(shippingAssignment) {
  const items = getTopLevelItems(shippingAssignment);
  if (items.length > 0 && items.every(isVirtualItem)) {
    return [];
  }

  const shipping = shippingAssignment?.shipping ?? {};
  const address = shipping.address ?? {};
  const countryId = normalizeText(address.country_id).toUpperCase();
  const region = normalizeText(address.region).toLowerCase();
  const method = normalizeText(shipping.method);

  const fees = [];
  if (countryId && countryId !== DOMESTIC_COUNTRY_ID) {
    fees.push({
      base_fee: 15,
      code: "international_handling_fee",
      label: "International Handling Fee",
    });
  } else if (
    countryId === DOMESTIC_COUNTRY_ID &&
    REMOTE_US_REGIONS.has(region)
  ) {
    fees.push({
      base_fee: 8,
      code: "remote_area_fee",
      label: "Remote Area Surcharge",
    });
  }

  if (method && EXPEDITED_METHOD_PATTERN.test(method)) {
    fees.push({
      base_fee: 7.5,
      code: "expedited_processing_fee",
      label: "Expedited Processing Fee",
    });
  }

  return fees;
}

/**
 * Runs all sample custom fee rules against the webhook payload.
 *
 * @param {object} params
 * @returns {Array<{base_fee: number, code: string, label: string}>}
 */
export function evaluateCustomFees(params) {
  const fees = [
    ...evaluateOrderThresholdFees(params?.total, params?.quote),
    ...evaluateDestinationFees(params?.shippingAssignment),
  ];

  const heavyFee = evaluateHeavyShipmentFee(params?.shippingAssignment);
  if (heavyFee) {
    fees.push(heavyFee);
  }

  const specialHandlingFee = evaluateSpecialHandlingFee(
    params?.shippingAssignment,
  );
  if (specialHandlingFee) {
    fees.push(specialHandlingFee);
  }

  return fees;
}
