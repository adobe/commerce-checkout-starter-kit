import { nonRetryableError } from "./errors.js";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}/u;

function isMissing(value) {
  return value === undefined || value === null || value === "";
}

function required(value, name) {
  if (isMissing(value)) {
    throw nonRetryableError(`Missing ${name}`);
  }
  return value;
}

function amount(value, name) {
  const result = Number(required(value, name));
  if (!Number.isFinite(result)) {
    throw nonRetryableError(`Invalid ${name}`);
  }
  return result;
}

function date(value, name) {
  const result = String(required(value, name));
  if (!DATE_PATTERN.test(result)) {
    throw nonRetryableError(`Invalid ${name}`);
  }
  return result.slice(0, 10);
}

// Commerce leaves totals empty on lines it does not calculate, such as a configurable product's child or a dynamic bundle's parent.
function isCalculatedLine(item) {
  return !(isMissing(item.row_total) && isMissing(item.tax_amount));
}

/**
 * Preserves Commerce amounts in order currency. The provider adapter decides how
 * to express tax-inclusive prices, discounts and refunds in its own API.
 */
export function buildTaxDocument({ type, salesDocument, order, invoice }) {
  required(salesDocument.entity_id, "document ID");
  required(order.entity_id, "order ID");
  if (String(salesDocument.order_id) !== String(order.entity_id)) {
    throw nonRetryableError("Document does not belong to the order");
  }

  const orderItems = new Map(
    (order.items ?? []).map((item) => [String(item.item_id), item]),
  );
  const lines = (salesDocument.items ?? [])
    .filter(isCalculatedLine)
    .map((item) => {
      const orderItemId = String(required(item.order_item_id, "order item ID"));
      const orderItem = orderItems.get(orderItemId);
      if (!orderItem) {
        throw nonRetryableError("Document item does not belong to the order");
      }
      return {
        discountAmount: amount(item.discount_amount ?? 0, "line discount"),
        discountTaxCompensationAmount: amount(
          item.discount_tax_compensation_amount ?? 0,
          "line discount tax compensation",
        ),
        number: orderItemId,
        parentOrderItemId: orderItem.parent_item_id ?? null,
        productType: required(orderItem.product_type, "product type"),
        quantity: amount(item.qty, "line quantity"),
        rowTotal: amount(item.row_total, "line total"),
        // Commerce leaves these empty on untaxed and zero-price lines.
        rowTotalIncludingTax: amount(
          item.row_total_incl_tax ?? 0,
          "line total including tax",
        ),
        sku: required(item.sku, "SKU"),
        taxAmount: amount(item.tax_amount ?? 0, "line tax"),
      };
    });
  // A credit memo that refunds only shipping or an adjustment has no items.
  if (!lines.length && type === "invoice") {
    throw nonRetryableError("Missing document items");
  }
  lines.sort((first, second) =>
    first.number.localeCompare(second.number, undefined, { numeric: true }),
  );

  return {
    adjustmentFee: amount(
      salesDocument.adjustment_negative ?? 0,
      "adjustment fee",
    ),
    adjustmentRefund: amount(
      salesDocument.adjustment_positive ?? 0,
      "adjustment refund",
    ),
    code: String(required(salesDocument.increment_id, "document number")),
    currency: required(order.order_currency_code, "order currency"),
    date: date(salesDocument.created_at, "document date"),
    invoiceNumber:
      type === "creditmemo" && invoice
        ? String(required(invoice.increment_id, "invoice number"))
        : null,
    lines,
    orderDate: date(order.created_at, "order date"),
    orderNumber: required(order.increment_id, "order number"),
    shippingAmount: amount(
      salesDocument.shipping_amount ?? 0,
      "shipping amount",
    ),
    shippingTaxAmount: amount(
      salesDocument.shipping_tax_amount ?? 0,
      "shipping tax",
    ),
    storeId: required(order.store_id, "store ID"),
    taxAmount: amount(salesDocument.tax_amount, "document tax"),
    type,
  };
}
