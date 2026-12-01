import { createHash } from "node:crypto";

import { nonRetryableError } from "./errors.js";

const RETENTION_SECONDS = 7 * 24 * 60 * 60;

// Invoice and credit memo numbers can be equal, and State keys allow only a limited character set.
function stateKey(document) {
  const code = createHash("sha256").update(document.code).digest("hex");
  return `tax-reporting-demo.${document.type}.${code}`;
}

/**
 * A license-free recording stub, not a tax calculator or a filing service.
 * Replace record() with a provider adapter that enforces document uniqueness
 * and passes context.signal to its HTTP client.
 */
export function createDemoProvider(state) {
  return {
    async record(document) {
      const key = stateKey(document);
      const receipt = {
        id: `demo-${document.type}-${document.code}`,
        totalTax: document.taxAmount,
      };
      const value = JSON.stringify({ document, receipt });
      const inserted = await state.put(key, value, {
        ifNotExists: true,
        ttl: RETENTION_SECONDS,
      });
      if (inserted) {
        return { ...receipt, duplicate: false };
      }

      const existing = await state.get(key);
      if (!existing) {
        throw new Error("The recorded tax document could not be read");
      }
      if (existing.value !== value) {
        throw nonRetryableError(
          "A different tax document already uses this code",
          409,
        );
      }
      return { ...JSON.parse(existing.value).receipt, duplicate: true };
    },
  };
}
