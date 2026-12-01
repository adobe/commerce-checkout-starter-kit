import { main as collectTaxes } from "../src/commerce-extensibility-1/actions/collect-taxes/index.js";
import { createDemoProvider } from "../src/commerce-extensibility-1/actions/record-tax-document/demo-provider.js";
import { recordTaxDocument } from "../src/commerce-extensibility-1/actions/record-tax-document/processor.js";
import { createDemoEnvironment, salesEvent } from "./fixtures/tax-reporting.js";

const calculation = await collectTaxes({
  ENABLE_TELEMETRY: true,
  LOG_LEVEL: "error",
  oopQuote: {
    items: [
      {
        code: "sequence-1",
        discount_amount: 0,
        is_tax_included: false,
        quantity: 2,
        sku: "DEMO-SHIRT",
        unit_price: 100,
      },
    ],
  },
});
const calculatedTax = calculation.body.find(
  (operation) => operation.path === "oopQuote/items/0/tax",
).value.data.amount;

const demo = createDemoEnvironment();
const dependencies = { ...demo, provider: createDemoProvider(demo.state) };
const results = [];
for (const event of [
  salesEvent("invoice", 11),
  salesEvent("invoice", 11),
  salesEvent("invoice", 12),
  salesEvent("creditmemo", 21),
]) {
  // biome-ignore lint/performance/noAwaitInLoops: demonstrate sequential event delivery
  results.push(await recordTaxDocument(event, dependencies));
}
process.stdout.write(
  `${JSON.stringify(
    {
      calculatedCartTax: calculatedTax,
      note: "Saved sales entities and provider storage are simulated. No Commerce or tax provider is contacted.",
      recordedDocuments: demo.records.size,
      results,
    },
    null,
    2,
  )}\n`,
);
