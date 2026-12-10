import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkInfographicNumbers, renderInfographicSvg, type InfographicSpec } from "../src/lib/buzzy/infographic";

const base: InfographicSpec = {
  title: "Gold held above $4,200 through October",
  subtitle: "Spot price, the month's move, and what the flows did",
  layout: "poster",
  stats: [
    { label: "Spot close, 31 Oct", value: "$4,200", unit: "USD/oz", source: "coinmarketcap.com" },
    { label: "Month move", value: "6.4", unit: "%", source: "coinmarketcap.com" },
    { label: "ETF inflow", value: "$1.2", unit: "B", source: "reuters.com" },
    { label: "Open interest", value: "512000", unit: "lots", source: "cmegroup.com" },
  ],
  charts: [
    {
      kind: "bar",
      title: "Weekly close",
      rows: [
        { label: "Week 1", value: 3900 },
        { label: "Week 2", value: 4010 },
        { label: "Week 3", value: 4120 },
        { label: "Week 4", value: 4200 },
      ],
      source: "coinmarketcap.com",
    },
  ],
  sections: [
    { heading: "What moved it", body: "A softer dollar and steady central-bank buying carried the metal through a quiet month." },
    { heading: "What to watch", body: "The November print and whether ETF inflows hold above a billion." },
    { heading: "Caveat", body: "Spot moves; the figure above is the 31 October close." },
  ],
};

const readPages = [
  { url: "https://coinmarketcap.com/currencies/bitcoin/", text: "Gold closed at $4,200 an ounce, up 6.4% on the month." },
  { url: "https://reuters.com/markets/gold", text: "ETF inflows reached $1.2 billion in October." },
  { url: "https://cmegroup.com/gold", text: "Open interest stood at 512,000 lots." },
];

const out = process.argv[2] || ".";
const grounded = checkInfographicNumbers(base, { readPages });
console.log("demoted:", JSON.stringify(grounded.demoted));
for (const layout of ["poster", "slide", "square"] as const) {
  const svg = renderInfographicSvg({ ...grounded.spec, layout });
  const file = join(out, `infographic-${layout}.svg`);
  writeFileSync(file, svg);
  console.log(file, svg.length, "bytes");
}
