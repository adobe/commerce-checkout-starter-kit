import { createHash } from "node:crypto";

import {
  getCommerceClient,
  resolveIoEventCode,
} from "@adobe/aio-commerce-lib-app";
import { resolveImsAuthParams } from "@adobe/aio-commerce-sdk/auth";
import {
  buildErrorResponse,
  internalServerError,
  isSuccessResponse,
  ok,
} from "@adobe/aio-commerce-sdk/core/responses";
import state from "@adobe/aio-lib-state";
import {
  getInstrumentationHelpers,
  instrumentEntrypoint,
} from "@adobe/aio-lib-telemetry";

import appConfig from "#app.commerce.config";

import { checkoutMetrics } from "../checkout-metrics.js";
import { telemetryConfig } from "../telemetry.js";

const EVENT_TYPES = new Map(
  [
    ["observer.sales_order_creditmemo_save_after", "creditmemo"],
    ["observer.sales_order_invoice_save_after", "invoice"],
  ].map(([name, type]) => [
    resolveIoEventCode(appConfig.metadata.id, name, "commerce"),
    type,
  ]),
);
const ENTITY_ID_PATTERN = /^[1-9]\d*$/u;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}/u;
// Leaves time for the Commerce reads inside the 60-second I/O Events delivery window.
const PROVIDER_TIMEOUT_MS = 20_000;
const DEMO_RETENTION_SECONDS = 7 * 24 * 60 * 60;

// A failure that a later delivery can't fix, so the action returns a 4xx status that I/O Events doesn't retry.
function rejectedError(message, statusCode = 400) {
  return Object.assign(new Error(message), { rejected: true, statusCode });
}

function isMissing(value) {
  return value === undefined || value === null || value === "";
}

function required(value, name) {
  if (isMissing(value)) {
    throw rejectedError(`Missing ${name}`);
  }
  return value;
}

function amount(value, name) {
  const result = Number(required(value, name));
  if (!Number.isFinite(result)) {
    throw rejectedError(`Invalid ${name}`);
  }
  return result;
}

function date(value, name) {
  const result = String(required(value, name));
  if (!DATE_PATTERN.test(result)) {
    throw rejectedError(`Invalid ${name}`);
  }
  return result.slice(0, 10);
}

function entityId(value, name) {
  const id = String(value ?? "");
  if (!ENTITY_ID_PATTERN.test(id)) {
    throw rejectedError(`Missing or invalid ${name}`);
  }
  return id;
}

// Commerce leaves totals empty on lines it doesn't calculate, such as a configurable product's child or a dynamic bundle's parent.
function isCalculatedLine(item) {
  return !(isMissing(item.row_total) && isMissing(item.tax_amount));
}

function buildLine(item, orderItems) {
  const orderItemId = String(required(item.order_item_id, "order item ID"));
  const orderItem = orderItems.get(orderItemId);
  if (!orderItem) {
    throw rejectedError("Document item does not belong to the order");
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
}

/**
 * Builds a provider-neutral document from the amounts that Commerce saved, in
 * order currency.
 */
function buildTaxDocument({ type, salesDocument, order, invoice }) {
  if (String(salesDocument.order_id) !== String(order.entity_id)) {
    throw rejectedError("Document does not belong to the order");
  }
  const orderItems = new Map(
    (order.items ?? []).map((item) => [String(item.item_id), item]),
  );
  const lines = (salesDocument.items ?? [])
    .filter(isCalculatedLine)
    .map((item) => buildLine(item, orderItems))
    .sort((first, second) =>
      first.number.localeCompare(second.number, undefined, { numeric: true }),
    );
  // A credit memo that refunds only shipping or an adjustment has no items.
  if (!lines.length && type === "invoice") {
    throw rejectedError("Missing document items");
  }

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
    invoiceNumber: invoice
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

/**
 * Demo provider that saves the document in App Builder State instead of
 * sending it to a tax provider. Replace it with a call to your provider's API
 * that passes `context.signal` to the HTTP client and returns
 * `{ id, totalTax, duplicate }`. Return `totalTax` as a positive amount for
 * credit memos too, because it is compared with the tax that Commerce saved.
 *
 * @param {object} document the tax document
 * @param {object} _context the order, the invoice or credit memo, its invoice and an abort signal
 * @returns {object} the provider receipt
 */
async function recordWithProvider(document, _context) {
  const store = await state.init();
  // Invoice and credit memo numbers can be equal, and State keys allow only a limited character set.
  const key = `tax-reporting-demo.${document.type}.${createHash("sha256").update(document.code).digest("hex")}`;
  const receipt = {
    id: `demo-${document.type}-${document.code}`,
    totalTax: document.taxAmount,
  };
  const value = JSON.stringify({ document, receipt });
  if (
    await store.put(key, value, {
      ifNotExists: true,
      ttl: DEMO_RETENTION_SECONDS,
    })
  ) {
    return { ...receipt, duplicate: false };
  }

  const existing = await store.get(key);
  if (!existing) {
    throw new Error("The recorded tax document could not be read");
  }
  if (existing.value !== value) {
    throw rejectedError("A different tax document already uses this code", 409);
  }
  return { ...receipt, duplicate: true };
}

async function recordTaxDocument(params, client) {
  const type = EVENT_TYPES.get(params.type);
  if (!type) {
    throw rejectedError("Unsupported tax reporting event");
  }
  const id = entityId(params.data?.value?.entity_id, "sales document ID");
  // Commerce sends the event before it commits, so read the saved document instead of the event data.
  const resource = type === "invoice" ? "invoices" : "creditmemo";
  const salesDocument = await client.get(`${resource}/${id}`).json();

  // This sample records only paid invoices and refunded credit memos, which both have state 2.
  if (Number(salesDocument.state) !== 2) {
    return { status: "skipped", type };
  }
  const orderId = entityId(salesDocument.order_id, "order ID");
  const order = await client.get(`orders/${orderId}`).json();
  const invoice =
    type === "creditmemo" && salesDocument.invoice_id
      ? await client
          .get(`invoices/${entityId(salesDocument.invoice_id, "invoice ID")}`)
          .json()
      : null;
  const document = buildTaxDocument({ invoice, order, salesDocument, type });
  const receipt = await recordWithProvider(document, {
    invoice,
    order,
    salesDocument,
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });

  return {
    code: document.code,
    currency: document.currency,
    duplicate: receipt.duplicate === true,
    expectedTax: document.taxAmount,
    orderNumber: document.orderNumber,
    providerId: receipt.id,
    reportedTax: receipt.totalTax,
    status:
      Math.abs(document.taxAmount - receipt.totalTax) < 0.000_001
        ? "recorded"
        : "mismatch",
    type,
  };
}

/**
 * Records a paid invoice or a refunded credit memo with the tax provider.
 * I/O Events retries 429 and 5xx responses, so only failures that a later
 * delivery can fix return 500.
 *
 * @param {object} params the Commerce event and the action inputs
 * @returns {object} an SDK success or error response
 */
async function recordTaxDocumentAction(params) {
  const { logger } = getInstrumentationHelpers();
  const event = { id: params.id, type: params.type };

  try {
    const client = await getCommerceClient(resolveImsAuthParams(params));
    const result = await recordTaxDocument(params, client);
    const status = result.duplicate ? "duplicate" : result.status;
    if (status === "mismatch") {
      logger.warn("Provider tax differs from Commerce tax", { event, result });
    } else {
      logger.info("Tax document processed", { event, result });
    }
    checkoutMetrics.recordTaxDocumentCounter.add(1, { status });
    return ok({ body: result });
  } catch (error) {
    if (error.rejected === true) {
      logger.error("Tax document rejected", { error: error.message, event });
      checkoutMetrics.recordTaxDocumentCounter.add(1, { status: "rejected" });
      return buildErrorResponse(error.statusCode, {
        body: { message: error.message },
      });
    }
    logger.error("Tax document not recorded, waiting for a retry", {
      error: error.message,
      event,
    });
    checkoutMetrics.recordTaxDocumentCounter.add(1, { status: "error" });
    return internalServerError(error.message);
  }
}

export const main = instrumentEntrypoint(recordTaxDocumentAction, {
  ...telemetryConfig,
  isSuccessful: isSuccessResponse,
});
