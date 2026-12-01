import { resolveIoEventCode } from "@adobe/aio-commerce-lib-app";

import appConfig from "#app.commerce.config";

import { buildTaxDocument } from "./document.js";
import { nonRetryableError } from "./errors.js";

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
// Leaves time for the Commerce reads inside the 60-second I/O Events delivery window.
const PROVIDER_TIMEOUT_MS = 20_000;

function entityId(value, name) {
  const id = String(value ?? "");
  if (!ENTITY_ID_PATTERN.test(id)) {
    throw nonRetryableError(`Missing or invalid ${name}`);
  }
  return id;
}

async function readSalesDocument(client, resource, id) {
  const salesDocument = await client.get(`${resource}/${id}`).json();
  if (String(salesDocument.entity_id) !== id) {
    throw nonRetryableError("Unexpected sales document ID");
  }
  return salesDocument;
}

// The race also stops waiting for adapters that ignore the signal.
async function recordWithTimeout(provider, document, context, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  const recording = provider.record(document, { ...context, signal });
  const timeout = new Promise((_resolve, reject) => {
    signal.addEventListener(
      "abort",
      () => reject(new Error("Tax provider did not respond in time")),
      { once: true },
    );
  });
  return await Promise.race([recording, timeout]);
}

/**
 * Reads the persisted sales entity instead of posting an event's partial,
 * potentially pre-commit snapshot to the provider.
 */
export async function recordTaxDocument(
  event,
  { client, provider, providerTimeoutMs = PROVIDER_TIMEOUT_MS },
) {
  const type = EVENT_TYPES.get(event.type);
  if (!type) {
    throw nonRetryableError("Unsupported tax reporting event");
  }
  const id = entityId(event.data?.value?.entity_id, "sales document ID");
  const resource = type === "invoice" ? "invoices" : "creditmemo";
  const salesDocument = await readSalesDocument(client, resource, id);

  // This sample records only paid invoices and completed refunds (both state 2).
  if (Number(salesDocument.state) !== 2) {
    return { status: "skipped", type };
  }
  const orderId = entityId(salesDocument.order_id, "order ID");
  const order = await client.get(`orders/${orderId}`).json();
  const invoice =
    type === "creditmemo" && salesDocument.invoice_id
      ? await readSalesDocument(
          client,
          "invoices",
          entityId(salesDocument.invoice_id, "invoice ID"),
        )
      : null;
  const document = buildTaxDocument({ invoice, order, salesDocument, type });
  const receipt = await recordWithTimeout(
    provider,
    document,
    { invoice, order, salesDocument },
    providerTimeoutMs,
  );
  if (!(receipt?.id && Number.isFinite(receipt.totalTax))) {
    throw new Error("Invalid tax provider receipt");
  }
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
