/**
 * Custom fees (out-of-process totals collector 1.2.0 and later):
 * Evaluates order threshold, weight, special-handling, and destination fee rules using filtered
 * `total` and `quote` dot-path fields plus `shippingAssignment`.
 * Returns the fees as a `result/fees` replace, or `success` when none apply. From 1.2.1, `success`
 * also removes fees added by an earlier call.
 *
 * Runs with `require-adobe-auth: true`; Commerce's webhook signature verification is handled by
 * the App Management platform via the declarative `webhooks[]` subscription in
 * `app.commerce.config.ts`, so `params` arrives as the already-parsed webhook payload.
 */
import {
  exceptionOperation,
  isWebhookSuccessful,
  ok,
  replaceOperation,
  successOperation,
} from "@adobe/aio-commerce-sdk/webhooks/responses";
import {
  defineMetrics,
  getInstrumentationHelpers,
  instrumentEntrypoint,
} from "@adobe/aio-lib-telemetry";
import { ValueType } from "@adobe/aio-lib-telemetry/otel";

import { evaluateCustomFees } from "../../lib/fee-rules.js";
import { telemetryConfig } from "../telemetry.js";

const feeMetrics = defineMetrics((meter) => ({
  feeRequestsCounter: meter.createCounter(
    "checkout.custom_fees.requests_total",
    {
      description: "Total number of custom fee requests.",
      valueType: ValueType.INT,
    },
  ),
}));

function collectCustomFees(params) {
  const { logger } = getInstrumentationHelpers();

  try {
    logger.debug("Calculating custom fees", {
      baseCurrency: params?.quote?.base_currency_code ?? null,
      storeId: params?.quote?.store_id ?? null,
    });

    const fees = evaluateCustomFees(params);

    if (!fees.length) {
      feeMetrics.feeRequestsCounter.add(1, { status: "zero" });
      return ok(successOperation());
    }

    feeMetrics.feeRequestsCounter.add(1, { status: "success" });
    return ok(replaceOperation("result/fees", fees));
  } catch (err) {
    logger.error("Error in custom-fees:", err);
    feeMetrics.feeRequestsCounter.add(1, {
      errorCode: "exception",
      status: "error",
    });
    return ok(exceptionOperation(`Server error: ${err.message}`));
  }
}

export const main = instrumentEntrypoint(collectCustomFees, {
  ...telemetryConfig,
  isSuccessful: isWebhookSuccessful,
});
