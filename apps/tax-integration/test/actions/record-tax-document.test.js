import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  createDemoEnvironment,
  salesEvent,
} from "../../scripts/fixtures/tax-reporting.js";
import { createDemoProvider } from "../../src/commerce-extensibility-1/actions/record-tax-document/demo-provider.js";
import { recordTaxDocument } from "../../src/commerce-extensibility-1/actions/record-tax-document/processor.js";

describe("tax document reporting", () => {
  let demo;
  let dependencies;

  beforeEach(() => {
    demo = createDemoEnvironment();
    dependencies = { ...demo, provider: createDemoProvider(demo.state) };
  });

  test("hydrates a minimal event and links the invoice and its lines to the order", async () => {
    const result = await recordTaxDocument(
      salesEvent("invoice", 11),
      dependencies,
    );

    expect(result).toMatchObject({
      currency: "USD",
      duplicate: false,
      expectedTax: 8.1,
      orderNumber: "000000100",
      reportedTax: 8.1,
      status: "recorded",
    });
    const [{ document }] = [...demo.records.values()].map(JSON.parse);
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

  test("replays concurrently without adding another document", async () => {
    const results = await Promise.all([
      recordTaxDocument(
        { ...salesEvent("invoice", 11), id: "event-a" },
        dependencies,
      ),
      recordTaxDocument(
        { ...salesEvent("invoice", 11), id: "event-b" },
        dependencies,
      ),
    ]);

    expect(demo.records.size).toBe(1);
    expect(results.map((result) => result.duplicate).sort()).toEqual([
      false,
      true,
    ]);
    expect(results[0].providerId).toBe(results[1].providerId);
  });

  test("records a virtual invoice when Commerce omits shipping amounts", async () => {
    demo.resources.get("orders/100").items[0].product_type = "virtual";
    const invoice = demo.resources.get("invoices/11");
    invoice.shipping_amount = undefined;
    invoice.shipping_tax_amount = null;

    const result = await recordTaxDocument(
      salesEvent("invoice", 11),
      dependencies,
    );

    expect(result.status).toBe("recorded");
    const [{ document }] = [...demo.records.values()].map(JSON.parse);
    expect(document).toMatchObject({
      shippingAmount: 0,
      shippingTaxAmount: 0,
    });
    expect(document.lines[0].productType).toBe("virtual");
  });

  test("records untaxed and zero-price lines that Commerce leaves without tax fields", async () => {
    demo.resources
      .get("orders/100")
      .items.push(
        { item_id: 502, product_type: "simple", sku: "DEMO-HAT" },
        { item_id: 503, product_type: "simple", sku: "DEMO-SAMPLE" },
      );
    demo.resources.get("invoices/11").items.push(
      {
        order_item_id: 502,
        qty: 1,
        row_total: 50,
        row_total_incl_tax: 50,
        sku: "DEMO-HAT",
      },
      { order_item_id: 503, qty: 1, row_total: 0, sku: "DEMO-SAMPLE" },
    );

    const result = await recordTaxDocument(
      salesEvent("invoice", 11),
      dependencies,
    );

    expect(result.status).toBe("recorded");
    const [{ document }] = [...demo.records.values()].map(JSON.parse);
    expect(document.lines.slice(1)).toMatchObject([
      { number: "502", rowTotalIncludingTax: 50, taxAmount: 0 },
      { number: "503", rowTotal: 0, rowTotalIncludingTax: 0, taxAmount: 0 },
    ]);
  });

  test("records a credit memo that refunds only shipping", async () => {
    Object.assign(demo.resources.get("creditmemo/21"), {
      items: [],
      shipping_amount: 5,
      shipping_tax_amount: 0.41,
      tax_amount: 0.41,
    });

    const result = await recordTaxDocument(
      salesEvent("creditmemo", 21),
      dependencies,
    );

    expect(result.status).toBe("recorded");
    const [{ document }] = [...demo.records.values()].map(JSON.parse);
    expect(document).toMatchObject({
      lines: [],
      shippingAmount: 5,
      taxAmount: 0.41,
      type: "creditmemo",
    });
  });

  test("separates partial invoices and links a refund to its invoice", async () => {
    const first = await recordTaxDocument(
      salesEvent("invoice", 11),
      dependencies,
    );
    const second = await recordTaxDocument(
      salesEvent("invoice", 12),
      dependencies,
    );
    const refund = await recordTaxDocument(
      salesEvent("creditmemo", 21),
      dependencies,
    );

    expect(new Set([first.code, second.code, refund.code]).size).toBe(3);
    const documents = [...demo.records.values()].map(
      (value) => JSON.parse(value).document,
    );
    expect(documents[2]).toMatchObject({
      code: "000000021",
      invoiceNumber: first.code,
      orderNumber: first.orderNumber,
      taxAmount: 4.05,
      type: "creditmemo",
    });
    expect(documents[2].lines[0]).toMatchObject({
      number: "501",
      quantity: 0.5,
    });
  });

  test("keeps an invoice and a credit memo with the same number apart", async () => {
    demo.resources.get("creditmemo/21").increment_id = "000000011";
    const invoice = await recordTaxDocument(
      salesEvent("invoice", 11),
      dependencies,
    );
    const refund = await recordTaxDocument(
      salesEvent("creditmemo", 21),
      dependencies,
    );

    expect(invoice.code).toBe(refund.code);
    expect(refund).toMatchObject({ duplicate: false, status: "recorded" });
    expect(demo.records.size).toBe(2);
  });

  test("reports calculated configurable and dynamic bundle lines in item ID order", async () => {
    const order = demo.resources.get("orders/100");
    order.items = [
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
    const invoice = demo.resources.get("invoices/11");
    invoice.items = [
      calculated(97, "DEMO-TEE-M", 20, 1.62),
      { order_item_id: 98, price: 0, qty: 1, sku: "DEMO-TEE-M" },
      { order_item_id: 701, price: 0, qty: 1, sku: "DEMO-KIT" },
      calculated(702, "DEMO-MUG", 10, 0.81),
      calculated(703, "DEMO-CAP", 5, 0.41),
    ];
    invoice.tax_amount = 2.84;

    expect(
      await recordTaxDocument(salesEvent("invoice", 11), dependencies),
    ).toMatchObject({ expectedTax: 2.84, status: "recorded" });
    const [{ document }] = [...demo.records.values()].map(JSON.parse);
    expect(document.lines).toEqual([
      expect.objectContaining({
        number: "97",
        parentOrderItemId: null,
        productType: "configurable",
      }),
      expect.objectContaining({ number: "702", parentOrderItemId: 701 }),
      expect.objectContaining({ number: "703", parentOrderItemId: 701 }),
    ]);
  });

  test.each(["invoice", "creditmemo"])(
    "skips a %s that is not finalized",
    async (type) => {
      const id = type === "invoice" ? 11 : 21;
      demo.resources.get(
        type === "invoice" ? "invoices/11" : "creditmemo/21",
      ).state = 3;
      expect(
        await recordTaxDocument(salesEvent(type, id), dependencies),
      ).toMatchObject({ status: "skipped" });
      expect(demo.records.size).toBe(0);
    },
  );

  test("does not use a partial event payload if the saved invoice is not visible", async () => {
    const invoice = demo.resources.get("invoices/11");
    demo.resources.delete("invoices/11");
    await expect(
      recordTaxDocument(
        { ...salesEvent("invoice", 11), data: { value: invoice } },
        dependencies,
      ),
    ).rejects.toThrow("Sales document is not visible");
    expect(demo.records.size).toBe(0);

    demo.resources.set("invoices/11", invoice);
    expect(
      await recordTaxDocument(salesEvent("invoice", 11), dependencies),
    ).toMatchObject({ status: "recorded" });
  });

  test("reports a provider tax mismatch without modifying Commerce", async () => {
    const record = vi
      .fn()
      .mockResolvedValue({ id: "provider-123", totalTax: 9 });
    const result = await recordTaxDocument(salesEvent("invoice", 11), {
      ...dependencies,
      provider: { record },
    });
    expect(result).toMatchObject({
      expectedTax: 8.1,
      reportedTax: 9,
      status: "mismatch",
    });
    const [, context] = record.mock.calls[0];
    expect(context.order.items[0].item_id).toBe(501);
    expect(context.signal).toBeInstanceOf(AbortSignal);
    expect(demo.resources.get("invoices/11").tax_amount).toBe(8.1);
  });

  test("propagates provider failures and rejects invalid receipts", async () => {
    const provider = {
      record: vi.fn().mockRejectedValue(new Error("Provider unavailable")),
    };
    await expect(
      recordTaxDocument(salesEvent("invoice", 11), {
        ...dependencies,
        provider,
      }),
    ).rejects.toThrow("Provider unavailable");
    provider.record.mockResolvedValue({ id: "provider-123" });
    await expect(
      recordTaxDocument(salesEvent("invoice", 11), {
        ...dependencies,
        provider,
      }),
    ).rejects.toThrow("Invalid tax provider receipt");
  });

  test("stops waiting for a provider that does not respond", async () => {
    const record = vi.fn(() => new Promise(() => undefined));
    await expect(
      recordTaxDocument(salesEvent("invoice", 11), {
        ...dependencies,
        provider: { record },
        providerTimeoutMs: 10,
      }),
    ).rejects.toThrow("Tax provider did not respond in time");
    expect(record.mock.calls[0][1].signal.aborted).toBe(true);
  });

  test("refuses to overwrite a previously recorded financial document", async () => {
    await recordTaxDocument(salesEvent("invoice", 11), dependencies);
    demo.resources.get("invoices/11").tax_amount = 10;
    await expect(
      recordTaxDocument(salesEvent("invoice", 11), dependencies),
    ).rejects.toMatchObject({
      message: "A different tax document already uses this code",
      statusCode: 409,
    });
    expect(JSON.parse([...demo.records.values()][0]).document.taxAmount).toBe(
      8.1,
    );
  });

  test.each([
    [
      "missing order line",
      (invoice) => {
        invoice.items[0].order_item_id = 999;
      },
    ],
    [
      "invalid tax",
      (invoice) => {
        invoice.tax_amount = "invalid";
      },
    ],
    [
      "missing line total",
      (invoice) => {
        invoice.items[0].row_total = undefined;
      },
    ],
    [
      "invalid line tax",
      (invoice) => {
        invoice.items[0].tax_amount = "invalid";
      },
    ],
    [
      "no calculated lines",
      (invoice) => {
        invoice.items[0].row_total = undefined;
        invoice.items[0].tax_amount = undefined;
      },
    ],
  ])("rejects incomplete data: %s", async (_name, update) => {
    update(demo.resources.get("invoices/11"));
    await expect(
      recordTaxDocument(salesEvent("invoice", 11), dependencies),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(demo.records.size).toBe(0);
  });

  test("rejects an unsupported event before reading Commerce", async () => {
    await expect(
      recordTaxDocument({ type: "other" }, dependencies),
    ).rejects.toThrow("Unsupported");
    await expect(
      recordTaxDocument(salesEvent("invoice", "../orders"), dependencies),
    ).rejects.toThrow("invalid sales document ID");
  });
});
