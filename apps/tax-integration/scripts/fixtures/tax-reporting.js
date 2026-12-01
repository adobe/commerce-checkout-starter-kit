export function createDemoEnvironment() {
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
  const resources = new Map([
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
  const records = new Map();
  return {
    client: {
      get(path) {
        return {
          json() {
            if (!resources.has(path)) {
              return Promise.reject(new Error("Sales document is not visible"));
            }
            return Promise.resolve(structuredClone(resources.get(path)));
          },
        };
      },
    },
    records,
    resources,
    state: {
      get(key) {
        const value = records.get(key);
        return Promise.resolve(value ? { value } : undefined);
      },
      put(key, value, options) {
        if (options.ifNotExists && records.has(key)) {
          return Promise.resolve(null);
        }
        records.set(key, value);
        return Promise.resolve(key);
      },
    },
  };
}

export function salesEvent(type, id) {
  return {
    data: { value: { entity_id: id } },
    type: `com.adobe.commerce.checkout_tax_integration.observer.sales_order_${type}_save_after`,
  };
}
