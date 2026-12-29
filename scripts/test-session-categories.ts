/** Session categories and the summary-reply reader. Run: npx tsx scripts/test-session-categories.ts */
import { SESSION_CATEGORIES, categorize, categoryOf, parseSummaryReply, publicCategories } from "../src/lib/buzzy/sessionCategories";

let fail = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};

const cases: Array<[string, string]> = [
  ["Please schedule a meeting with Sam and add it to my calendar for tomorrow", "plans"],
  ["Draft an email reply to the customer in my inbox", "email"],
  ["Write a blog article with a better headline", "writing"],
  ["Research and compare the sources on this study", "research"],
  ["Fix the bug in my website javascript function", "code"],
  ["Design a logo and a poster, pick the colour", "pictures"],
  ["Find me the lyrics and melody of this song", "music"],
  ["Make me an audiobook of Ruth 1:14-18 with music", "video"],
  ["A short video of a squirrel running up a tree", "video"],
  ["Clip art of a bee, please", "pictures"],
  ["Make a clip of a squirrel", "video"],
  ["Make a budget and check the invoice and tax", "chat"],
  ["Explain this lesson so I can learn for my homework quiz", "learning"],
  ["I want to buy a gift, find a good deal in the store", "shopping"],
  ["Plan a trip: flight, hotel and itinerary for our vacation", "travel"],
  ["Help me with a workout, my diet and sleep", "chat"],
  ["A recipe for the kitchen, and the garden needs cleaning", "home"],
  ["Hello there", "chat"],
  ["", "chat"],
  ["The planet Mars is red", "chat"],
  ["PLAN the WEEK", "plans"],
];
for (const [text, want] of cases) check(`categorize: ${text.slice(0, 40) || "(empty)"}`, categorize(text), want);
check("tie goes to the earlier category", categorize("meeting email"), "plans");
check("order and count", SESSION_CATEGORIES.map((c) => c.key).join(","),
  "chat,plans,email,writing,research,code,pictures,video,music,money,learning,shopping,travel,health,home");
check("categoryOf unknown", categoryOf("nope").key, "chat");
check("categoryOf null", categoryOf(null).key, "chat");
check("categoryOf code emoji", categoryOf("code").emoji, "💻");
check("publicCategories has no words", Object.keys(publicCategories()[1]!).sort(), ["emoji", "key", "label"]);

check("fenced JSON", parseSummaryReply('```json\n{"title":"Trip to Rome","summary":"Planning flights.","category":"travel"}\n```'),
  { title: "Trip to Rome", summary: "Planning flights.", category: "travel" });
check("JSON with text around it", parseSummaryReply('Sure! {"title":"\\"Budget review.\\"","summary":"Q3 numbers","category":"MONEY"} hope it helps'),
  { title: "Budget review", summary: "Q3 numbers", category: null });
check("a category in capitals", parseSummaryReply('{"title":"Hello","summary":"x","category":"TRAVEL"}').category, "travel");
check("an old category still has its name", [categoryOf("health").label, categoryOf("money").label], ["Health", "Money"]);
check("invalid category", parseSummaryReply('{"title":"Hello","summary":"x","category":"astrology"}').category, null);
check("overlong title (chars)", parseSummaryReply(`{"title":"${"a".repeat(61)}","summary":"x","category":"chat"}`).title, null);
check("overlong title (words)", parseSummaryReply('{"title":"one two three four five six seven eight nine","summary":"x"}').title, null);
check("one-char title", parseSummaryReply('{"title":"A"}').title, null);
check("summary clipped to 30 words", parseSummaryReply(`{"summary":"${Array(40).fill("w").join(" ")}"}`).summary?.split(" ").length, 30);
check("plain line", parseSummaryReply("Planning a Rome trip with flights and hotels."),
  { title: null, summary: "Planning a Rome trip with flights and hotels.", category: null });
check("empty", parseSummaryReply(""), { title: null, summary: null, category: null });
check("broken JSON", parseSummaryReply('{"title": '), { title: null, summary: null, category: null });

if (fail) { console.log(`\n${fail} FAILED`); process.exit(1); }
console.log("\nall passed");
