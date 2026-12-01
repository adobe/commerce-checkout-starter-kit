import { getCommerceClient } from "@adobe/aio-commerce-lib-app";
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

import { checkoutMetrics } from "../checkout-metrics.js";
import { telemetryConfig } from "../telemetry.js";
import { createDemoProvider } from "./demo-provider.js";
import { isNonRetryableError } from "./errors.js";
import { recordTaxDocument } from "./processor.js";

/**
 * Records a paid invoice or a completed credit memo with the tax provider.
 * I/O Events retries 429 and 5xx responses, so only failures that a later
 * delivery can fix return 500.
 *
 * @param {object} params the Commerce event and the action inputs
 * @returns {object} an SDK success or error response
 */
async function recordTaxDocumentAction(params) {
  if (String(params.ENABLE_TAX_REPORTING_DEMO) !== "true") {
    return ok({ body: { status: "disabled" } });
  }
  const { logger } = getInstrumentationHelpers();
  const event = { id: params.id, type: params.type };

  try {
    const client = await getCommerceClient(resolveImsAuthParams(params));
    const provider = createDemoProvider(await state.init());
    const result = await recordTaxDocument(params, { client, provider });
    const status = result.duplicate ? "duplicate" : result.status;
    if (status === "mismatch") {
      logger.warn("Provider tax differs from Commerce tax", { event, result });
    } else {
      logger.info("Tax document processed", { event, result });
    }
    checkoutMetrics.recordTaxDocumentCounter.add(1, { status });
    return ok({ body: result });
  } catch (error) {
    if (isNonRetryableError(error)) {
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
