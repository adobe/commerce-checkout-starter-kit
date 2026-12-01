import { beforeEach, expect, test, vi } from "vitest";

import {
  createDemoEnvironment,
  salesEvent,
} from "../../scripts/fixtures/tax-reporting.js";

vi.mock("@adobe/aio-commerce-lib-app", async (importOriginal) => ({
  ...(await importOriginal()),
  getCommerceClient: vi.fn(),
}));
vi.mock("@adobe/aio-commerce-sdk/auth", () => ({
  resolveImsAuthParams: vi.fn((params) => params),
}));
vi.mock("@adobe/aio-lib-state", () => ({
  default: { init: vi.fn() },
}));

const { getCommerceClient } = await import("@adobe/aio-commerce-lib-app");
const { default: state } = await import("@adobe/aio-lib-state");
const { main } = await import(
  "../../src/commerce-extensibility-1/actions/record-tax-document/index.js"
);

let demo;

function enabled(event) {
  return {
    ...event,
    ENABLE_TAX_REPORTING_DEMO: "true",
    ENABLE_TELEMETRY: true,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  demo = createDemoEnvironment();
  getCommerceClient.mockResolvedValue(demo.client);
  state.init.mockResolvedValue(demo.state);
});

test("is disabled by default without reading Commerce or initializing storage", async () => {
  expect(await main(salesEvent("invoice", 11))).toMatchObject({
    body: { status: "disabled" },
    statusCode: 200,
  });
  expect(getCommerceClient).not.toHaveBeenCalled();
  expect(state.init).not.toHaveBeenCalled();
});

test("records an event through the associated Commerce client and demo provider", async () => {
  expect(await main(enabled(salesEvent("invoice", 11)))).toMatchObject({
    body: { expectedTax: 8.1, status: "recorded" },
    statusCode: 200,
  });
  expect(demo.records.size).toBe(1);
});

test.each([
  ["an unsupported event", () => ({ type: "other" }), 400],
  [
    "an invoice that is not visible yet",
    () => {
      demo.resources.delete("invoices/11");
      return salesEvent("invoice", 11);
    },
    500,
  ],
  [
    "a changed invoice that was already recorded",
    async () => {
      await main(enabled(salesEvent("invoice", 11)));
      demo.resources.get("invoices/11").tax_amount = 10;
      return salesEvent("invoice", 11);
    },
    409,
  ],
])("returns an error for %s", async (_name, prepare, statusCode) => {
  expect(await main(enabled(await prepare()))).toMatchObject({
    error: { statusCode },
    type: "error",
  });
});
