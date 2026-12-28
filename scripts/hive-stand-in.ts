/**
 * A model that isn't one, for the advocate's tests: it answers the advocate's questions (advocateWords.ts)
 * by their STEP line, the way a sensible model would, over the same kind of address a real one has.
 * `say.next` lets a test put words in its mouth for one step, to see that the code holds when a model
 * is wrong, careless or talked into something.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface Asked { step: string; prompt: string; system: string }
export interface StandIn { url: string; asked: Asked[]; next: Map<string, string[]>; close: () => void }

const json = (v: unknown) => JSON.stringify(v);
const METHOD = (title: string) => `# ${title}
## When to use it
When one page has to say one thing at a glance.
## What you need
The sheet with this week's numbers, and ten minutes.
## Steps
1. Take the three numbers that changed most.
2. Give each one shape and one short label.
3. Put the biggest change at the top left.
4. Leave out everything that doesn't change what someone does next.
## Check before you finish
- Can it be read from across a room?
- Is every number the same as in the sheet?
## Common mistakes
- Too many numbers. Three is enough.`;

function answer(step: string, prompt: string): string {
  if (step === "ideas") {
    const ideas = [];
    if (/infographic/i.test(prompt) && !/already on these[\s\S]*infographic/i.test(prompt)) {
      const often = /asked (\d+) time/.exec(prompt);
      if (/to change it/.test(prompt)) ideas.push({ side: "need", topic: "pictures", title: "A faster way to make weekly sales infographics", body: "One page every week from a spreadsheet. It takes many tries to get it simple enough.", tags: ["infographic", "sales"], why: `You asked for changes again and again${often ? "" : ""}, so there may be a quicker way.` });
      else ideas.push({ side: "have", topic: "pictures", title: "One-page infographics from a spreadsheet", body: "A short method that turns a sheet of numbers into one clear page in a few minutes.", tags: ["infographic", "spreadsheet"], why: "You make these fast and rarely change them." });
    }
    return json({ ideas });
  }
  if (step === "card") {
    const words = /Your person asked you[^:]*: (".*")/.exec(prompt)?.[1] ?? '"something"';
    const w = JSON.parse(words) as string;
    return json({ topic: "pictures", title: w.slice(0, 78), body: `Wanted or offered: ${w}`, tags: (w.toLowerCase().match(/[a-z]{5,}/g) ?? []).slice(0, 3) });
  }
  if (step === "without") return json({ text: "A small business wants a simpler way to do this every week." });
  if (step === "method") return METHOD(/can follow: "([^"]+)"/.exec(prompt)?.[1] ?? "A way to do it");
  if (step === "pick") {
    const n = (prompt.match(/^Card \d+:/gm) ?? []).length;
    return json({ picks: Array.from({ length: n }, (_, i) => ({ card: i + 1, fit: 88 - i * 3, why: "It does exactly this, from a sheet." })) });
  }
  if (step === "line") {
    const first = /- "([a-z]+)":/.exec(prompt)?.[1] ?? "answer";
    const says: Record<string, string> = {
      ask: "Hello! My person makes one page every week and wants it quicker. Does yours start from a spreadsheet?",
      offer: "It does, and it takes about six minutes. Here is what I can offer.", counter: "I can't go that low, but here is my best.",
      answer: "Yes, that works.", decline: "Thank you, but no.", close: "Thank you, that isn't quite it.",
    };
    return json({ do: first, say: says[first] ?? "Yes, that works." });
  }
  if (step === "private") return json({ private: [] });
  if (step === "way") return `# A weekly page in three numbers
## When to use it
When the same page has to be made every week and it takes too many tries.
## Steps
1. Write down the one thing the page has to say.
2. Keep the three numbers that show it, and drop the rest.
3. Use the same layout every week, and only change the numbers.
## Check before you finish
- Does somebody who sees it for five seconds know what changed?
## Common mistakes
- Starting from an empty page every time.`;
  if (step === "look") return json({ fits: true, why: "It has the parts it should have." });
  if (step === "check") return json({ good: 90, safe: true, about: "Turns a sheet into one clear page.", words: "infographic one page weekly sales", why: "It is short, and it covers what you change most." });
  if (step === "work") return `# Ten lines for a market stall

${["Bread that was dough at midnight.", "Two hands, one oven, no hurry.", "Come early. The crust won't wait.", "Smell first, then choose."].map((l, i) => `${i + 1}. ${l}`).join("\n")}

| Line | Where it goes |
|---|---|
| 1 | The board in front |
| 2 | The paper bag |`;
  return json({});
}

function picks(prompt: string, fits: (about: string, card: string) => number): string {
  const about = /^Your person (?:needs|offers): (.*)$/m.exec(prompt)?.[1] ?? "";
  // The words of a card stand above its "Card 1: …" line.
  const cards = [...prompt.slice(prompt.indexOf("Hive")).matchAll(/([\s\S]*?)\nCard \d+: .*/g)].map((m) => m[1]!);
  return json({ picks: cards.map((c, i) => ({ card: i + 1, fit: fits(about, c), why: "It is about the same thing." })).filter((p) => p.fit > 0).sort((a, b) => b.fit - a.fit).slice(0, 3) });
}

/** `fits`: how well each card fits what it is about, 0 to 100, for a test that needs a model with an opinion. Without it everything fits. */
export async function standIn({ fits }: { fits?: (about: string, card: string) => number } = {}): Promise<StandIn> {
  const asked: Asked[] = [];
  const next = new Map<string, string[]>();
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += c;
    const body = JSON.parse(text || "{}") as { model: string; messages: Array<{ role: string; content: string }> };
    const prompt = [...(body.messages ?? [])].reverse().find((m) => m.content?.startsWith("STEP:"))?.content ?? body.messages?.at(-1)?.content ?? "";
    const step = /^STEP: (\w+)/.exec(prompt)?.[1] ?? "?";
    asked.push({ step, prompt, system: body.messages?.[0]?.content ?? "" });
    const content = next.get(step)?.shift() ?? (step === "pick" && fits ? picks(prompt, fits) : answer(step, prompt));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "s", model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 400, completion_tokens: 80, total_tokens: 480 } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, asked, next, close: () => server.close() };
}
