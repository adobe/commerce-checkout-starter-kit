import { beforeEach, describe, expect, test, vi } from "vitest";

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

function salesEvent(type, id) {
  return {
    data: { value: { entity_id: id } },
    ENABLE_TAX_REPORTING_DEMO: "true",
    ENABLE_TELEMETRY: true,
    type: `com.adobe.commerce.checkout_tax_integration.observer.sales_order_${type}_save_after`,
  };
}

function createResources() {
  const order = {
    created_at: "2026-01-15 10:00:00",
    entity_id: 100,
    increment_id: "000000100",
    items: [
      {
        item_id: 501,
        product_type: "simple",
        qty_ordered: 2,
        sku: "DEMO-SHIRT",
        tax_amount: 16.2,
      },
    ],
    order_currency_code: "USD",
    store_id: 1,
  };
  const invoice = {
    created_at: "2026-01-16 10:00:00",
    entity_id: 11,
    increment_id: "000000011",
    items: [
      {
        discount_amount: 0,
        order_item_id: 501,
        qty: 1,
        row_total: 100,
        row_total_incl_tax: 108.1,
        sku: "DEMO-SHIRT",
        tax_amount: 8.1,
      },
    ],
    order_id: 100,
    shipping_amount: 0,
    shipping_tax_amount: 0,
    state: 2,
    tax_amount: 8.1,
  };
  return new Map([
    ["orders/100", order],
    ["invoices/11", invoice],
    [
      "invoices/12",
      { ...structuredClone(invoice), entity_id: 12, increment_id: "000000012" },
    ],
    [
      "creditmemo/21",
      {
        ...structuredClone(invoice),
        entity_id: 21,
        increment_id: "000000021",
        invoice_id: 11,
        items: [
          {
            ...invoice.items[0],
            qty: 0.5,
            row_total: 50,
            row_total_incl_tax: 54.05,
            tax_amount: 4.05,
          },
        ],
        tax_amount: 4.05,
      },
    ],
  ]);
}

describe("record-tax-document", () => {
  let resources;
  let records;
  let store;

  function recordedDocuments() {
    return [...records.values()].map((value) => JSON.parse(value).document);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    resources = createResources();
    records = new Map();
    store = {
      get: vi.fn((key) => {
        const value = records.get(key);
        return Promise.resolve(value ? { value } : undefined);
      }),
      put: vi.fn((key, value, options) => {
        if (options.ifNotExists && records.has(key)) {
          return Promise.resolve(null);
        }
        records.set(key, value);
        return Promise.resolve(key);
      }),
    };
    getCommerceClient.mockResolvedValue({
      get: vi.fn((path) => ({
        json: () =>
          resources.has(path)
            ? Promise.resolve(structuredClone(resources.get(path)))
            : Promise.reject(new Error("Sales document is not visible")),
      })),
    });
    state.init.mockResolvedValue(store);
  });

  test("is disabled by default without reading Commerce or initializing storage", async () => {
    const { ENABLE_TAX_REPORTING_DEMO: _, ...params } = salesEvent(
      "invoice",
      11,
    );

    expect(await main(params)).toMatchObject({
      body: { status: "disabled" },
      statusCode: 200,
    });
    expect(getCommerceClient).not.toHaveBeenCalled();
    expect(state.init).not.toHaveBeenCalled();
  });

  test("records the saved invoice and links its lines to the order", async () => {
    expect(await main(salesEvent("invoice", 11))).toMatchObject({
      body: {
        currency: "USD",
        duplicate: false,
        expectedTax: 8.1,
        orderNumber: "000000100",
        reportedTax: 8.1,
        status: "recorded",
      },
      statusCode: 200,
    });
    const [document] = recordedDocuments();
    expect(document).toMatchObject({
      code: "000000011",
      date: "2026-01-16",
      orderDate: "2026-01-15",
      orderNumber: "000000100",
    });
    expect(document.lines).toEqual([
      expect.objectContaining({ number: "501", quantity: 1, taxAmount: 8.1 }),
    ]);
  });

  test("records an invoice once when the event is delivered again at the same time", async () => {
    const responses = await Promise.all([
      main({ ...salesEvent("invoice", 11), id: "event-a" }),
      main({ ...salesEvent("invoice", 11), id: "event-b" }),
    ]);

    expect(records.size).toBe(1);
    expect(responses.map(({ body }) => body.duplicate).sort()).toEqual([
      false,
      true,
    ]);
    expect(responses[0].body.providerId).toBe(responses[1].body.providerId);
  });

  test("records a virtual invoice when Commerce omits shipping amounts", async () => {
    resources.get("orders/100").items[0].product_type = "virtual";
    const invoice = resources.get("invoices/11");
    invoice.shipping_amount = undefined;
    invoice.shipping_tax_amount = null;

    expect(await main(salesEvent("invoice", 11))).toMatchObject({
      body: { status: "recorded" },
    });
    const [document] = recordedDocuments();
    expect(document).toMatchObject({ shippingAmount: 0, shippingTaxAmount: 0 });
    expect(document.lines[0].productType).toBe("virtual");
  });

  test("records untaxed and zero-price lines that Commerce leaves without tax fields", async () => {
    resources
      .get("orders/100")
      .items.push(
        { item_id: 502, product_type: "simple", sku: "DEMO-HAT" },
        { item_id: 503, product_type: "simple", sku: "DEMO-SAMPLE" },
      );
    resources.get("invoices/11").items.push(
      {
        order_item_id: 502,
        qty: 1,
        row_total: 50,
        row_total_incl_tax: 50,
        sku: "DEMO-HAT",
      },
      { order_item_id: 503, qty: 1, row_total: 0, sku: "DEMO-SAMPLE" },
    );

    expect(await main(salesEvent("invoice", 11))).toMatchObject({
      body: { status: "recorded" },
    });
    expect(recordedDocuments()[0].lines.slice(1)).toMatchObject([
      { number: "502", rowTotalIncludingTax: 50, taxAmount: 0 },
      { number: "503", rowTotal: 0, rowTotalIncludingTax: 0, taxAmount: 0 },
    ]);
  });

  test("separates partial invoices and links a refund to its invoice", async () => {
    const first = await main(salesEvent("invoice", 11));
    const second = await main(salesEvent("invoice", 12));
    const refund = await main(salesEvent("creditmemo", 21));

    expect(
      new Set([first.body.code, second.body.code, refund.body.code]).size,
    ).toBe(3);
    const documents = recordedDocuments();
    expect(documents[2]).toMatchObject({
      code: "000000021",
      invoiceNumber: "000000011",
      orderNumber: "000000100",
      taxAmount: 4.05,
      type: "creditmemo",
    });
    expect(documents[2].lines[0]).toMatchObject({
      number: "501",
      quantity: 0.5,
    });
  });

  test("keeps an invoice and a credit memo with the same number apart", async () => {
    resources.get("creditmemo/21").increment_id = "000000011";

    const invoice = await main(salesEvent("invoice", 11));
    const refund = await main(salesEvent("creditmemo", 21));

    expect(invoice.body.code).toBe(refund.body.code);
    expect(refund.body).toMatchObject({
      duplicate: false,
      status: "recorded",
    });
    expect(records.size).toBe(2);
  });

  test("records calculated configurable and dynamic bundle lines in item ID order", async () => {
    resources.get("orders/100").items = [
      { item_id: 97, product_type: "configurable", sku: "DEMO-TEE-M" },
      {
        item_id: 98,
        parent_item_id: 97,
        product_type: "simple",
        sku: "DEMO-TEE-M",
      },
      { item_id: 701, product_type: "bundle", sku: "DEMO-KIT" },
      {
        item_id: 702,
        parent_item_id: 701,
        product_type: "simple",
        sku: "DEMO-MUG",
      },
      {
        item_id: 703,
        parent_item_id: 701,
        product_type: "simple",
        sku: "DEMO-CAP",
      },
    ];
    const calculated = (orderItemId, sku, rowTotal, taxAmount) => ({
      order_item_id: orderItemId,
      qty: 1,
      row_total: rowTotal,
      row_total_incl_tax: rowTotal + taxAmount,
      sku,
      tax_amount: taxAmount,
    });
    const invoice = resources.get("invoices/11");
    invoice.items = [
      calculated(97, "DEMO-TEE-M", 20, 1.62),
      { order_item_id: 98, price: 0, qty: 1, sku: "DEMO-TEE-M" },
      { order_item_id: 701, price: 0, qty: 1, sku: "DEMO-KIT" },
      calculated(702, "DEMO-MUG", 10, 0.81),
      calculated(703, "DEMO-CAP", 5, 0.41),
    ];
    invoice.tax_amount = 2.84;

    expect(await main(salesEvent("invoice", 11))).toMatchObject({
      body: { expectedTax: 2.84, status: "recorded" },
    });
    expect(recordedDocuments()[0].lines).toEqual([
      expect.objectContaining({
        number: "97",
        parentOrderItemId: null,
        productType: "configurable",
      }),
      expect.objectContaining({ number: "702", parentOrderItemId: 701 }),
      expect.objectContaining({ number: "703", parentOrderItemId: 701 }),
    ]);
  });

  test("records a credit memo that refunds only shipping", async () => {
    Object.assign(resources.get("creditmemo/21"), {
      items: [],
      shipping_amount: 5,
      shipping_tax_amount: 0.41,
      tax_amount: 0.41,
    });

    expect(await main(salesEvent("creditmemo", 21))).toMatchObject({
      body: { status: "recorded" },
    });
    expect(recordedDocuments()[0]).toMatchObject({
      lines: [],
      shippingAmount: 5,
      taxAmount: 0.41,
      type: "creditmemo",
    });
  });

  test.each([
    ["invoice", 11, "invoices/11"],
    ["creditmemo", 21, "creditmemo/21"],
  ])("skips a %s that is not finalized", async (type, id, path) => {
    resources.get(path).state = 3;

    expect(await main(salesEvent(type, id))).toMatchObject({
      body: { status: "skipped" },
    });
    expect(records.size).toBe(0);
  });

  test("returns 500 instead of using the event data when the saved invoice is not visible", async () => {
    const invoice = resources.get("invoices/11");
    resources.delete("invoices/11");

    expect(
      await main({ ...salesEvent("invoice", 11), data: { value: invoice } }),
    ).toMatchObject({ error: { statusCode: 500 }, type: "error" });
    expect(records.size).toBe(0);

    resources.set("invoices/11", invoice);
    expect(await main(salesEvent("invoice", 11))).toMatchObject({
      body: { status: "recorded" },
    });
  });

  test("returns 500 when the provider fails", async () => {
    store.put.mockRejectedValue(new Error("State unavailable"));

    expect(await main(salesEvent("invoice", 11))).toMatchObject({
      error: { statusCode: 500 },
      type: "error",
    });
  });

  test("returns 409 when a different document already uses the same code", async () => {
    await main(salesEvent("invoice", 11));
    resources.get("invoices/11").tax_amount = 10;

    expect(await main(salesEvent("invoice", 11))).toMatchObject({
      error: { statusCode: 409 },
      type: "error",
    });
    expect(recordedDocuments()[0].taxAmount).toBe(8.1);
  });

  test.each([
    [
      "an unsupported event",
      () => ({ ...salesEvent("invoice", 11), type: "other" }),
    ],
    ["an invalid ID", () => salesEvent("invoice", "../orders")],
    [
      "a line of another order",
      () => {
        resources.get("invoices/11").items[0].order_item_id = 999;
        return salesEvent("invoice", 11);
      },
    ],
    [
      "an invalid tax",
      () => {
        resources.get("invoices/11").tax_amount = "invalid";
        return salesEvent("invoice", 11);
      },
    ],
    [
      "a missing line total",
      () => {
        resources.get("invoices/11").items[0].row_total = undefined;
        return salesEvent("invoice", 11);
      },
    ],
    [
      "an invalid line tax",
      () => {
        resources.get("invoices/11").items[0].tax_amount = "invalid";
        return salesEvent("invoice", 11);
      },
    ],
    [
      "an invoice without calculated lines",
      () => {
        const [item] = resources.get("invoices/11").items;
        item.row_total = undefined;
        item.tax_amount = undefined;
        return salesEvent("invoice", 11);
      },
    ],
  ])("returns 400 for %s", async (_name, prepare) => {
    expect(await main(prepare())).toMatchObject({
      error: { statusCode: 400 },
      type: "error",
    });
    expect(records.size).toBe(0);
  });
});
