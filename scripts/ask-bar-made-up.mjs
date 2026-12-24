/**
 * A made-up BeeZilla server for the question bar and Privacy and approvals: the answers have the shapes of
 * docs/beezilla/HIVE.md (approvals.ts, advocateShare.ts, openBoards.ts, hiveAgentKeys.ts) and it remembers
 * what it is told. Used by test-sweep-privacy-page.mjs and, in a browser, by probe-ask-bar.mjs.
 */
// Only the kinds that can come up (CATEGORIES in approvals.ts, `live`).
const KINDS = [
  ["security_check", "Check your set-up for safety", "2", "BeeZilla checks that your set-up is safe and up to date, without sending anything to the Hive or the web."],
  ["set_up", "Set something up for you", "4", "BeeZilla sets up or turns off something in your account, like a scheduled job."],
  ["look_web", "Search the web", "3", "BeeZilla searches the web for a better way to do something, so a search engine sees the words it looks for."],
  ["ask_hive", "Say on the Hive what you need", "3", "BeeZilla puts up a card that says what you need, with a number on it instead of your name."],
  ["take_free", "Take in something free", "3", "BeeZilla brings in something free from the Hive or the web, and checks it before using it."],
  ["offer", "Offer what you're good at", "5", "BeeZilla says on the Hive what you're good at, and hands it over for the price you set."],
  ["do_work", "Do a piece of work for someone", "5", "BeeZilla does a piece of work for someone on the Hive, with your AI."],
  ["spend_honey", "Pay Honey Drops", "4–7", "BeeZilla pays for something with your Honey Drops. The more it costs, the higher the risk."],
  ["swap", "Swap something", "6", "BeeZilla gives something of yours for something of theirs."],
];
// Asked every time, whatever somebody says: listed again on the day something asks about it.
const PERSONAL = ["personal", "Anything about your private life", "10", "Your health, family, faith, politics or home: BeeZilla asks about these every time."];
// Paying, and what is only listed the day something asks about it: "fine up to" never covers those.
const OWN = new Set(["spend_honey", "share_board", "send_file", "personal"]);
/** How far a standing yes goes in thirty days (MOSTS in approvals.ts): to start with, at most, and in words. */
const MOSTS = { spend_honey: [100, 500, "Honey Drops", (n) => `pay up to ${n} Honey Drops in 30 days`], offer: [10, 100, "offers", (n) => `offer up to ${n} things in 30 days`], swap: [5, 100, "swaps", (n) => `swap up to ${n} things in 30 days`] };
const always = (category, n) => `Always yes lets BeeZilla ${MOSTS[category][3](n)} without asking, this one included. Past that it asks again. You can change the number in Privacy and approvals.`;
const at = (hours) => new Date(Date.UTC(2026, 11, 24, 9) - hours * 3_600_000).toISOString();
const ask = (n, more) => ({
  id: "ask_" + String(n).padStart(24, "0"), category: "look", kind: "Look on the Hive", risk: 2, riskWord: "almost harmless", riskSays: "the Hive sees what BeeZilla looks for, but not who is asking",
  title: "Shall I look for a better way to write your invoices?", why: "You wrote four this week, and each took about twenty minutes.",
  leaves: [], honey: 0, honeySays: "", yes: "Yes", no: "No thanks", remembers: true, alwaysSays: "", status: "waiting", by: null, outcome: "", createdAt: at(n), decidedAt: null, ...more,
});
export const ASKS = {
  simple: ask(1, {}),
  honey: ask(2, {
    category: "spend_honey", kind: "Pay Honey Drops", risk: 5, riskWord: "some risk", riskSays: "your Honey Drops go to a stranger, for something you haven't tried yet", title: "Pay 40 Honey Drops for a ready-made invoice template?",
    why: "It does what you spend an hour on each week. Three people used it, and all three kept it.", honey: 40, honeySays: "Honey Drops are BeeZilla's own credits, not money. You have 95.", yes: "Pay 40", remembers: false, alwaysSays: always("spend_honey", 100),
    leaves: [{ label: "What I would answer them", text: "Yes, 40 Honey Drops is fine. We would use it for small jobs: a few lines each, with tax.\nCan it add a due date?" }],
  }),
  card: ask(3, {
    category: "ask_hive", kind: "Say on the Hive what you need", risk: 3, riskWord: "very low risk", riskSays: "strangers read what you need, without your name", title: "May I ask on the Hive for a good way to plan deliveries?",
    why: "You planned the same round by hand on Monday, Tuesday and Thursday.",
    leaves: [{ label: "Title", text: "Planning a delivery round" }, { label: "What the card says", text: "Looking for a way to put about 15 stops in a good order, with opening hours. Free or for a few Honey Drops." }],
  }),
};

export function madeUp({ share = 7, chosen = true, calls = 0, lately = 2, asks = 2, checked = false, own = false, local = false, signedOut = false, notBuilt = false, personal = false, honey = true } = {}) {
  const S = {
    honey,
    mode: "advocate", share, chosen, calls, paused: false, renewsOn: null, planSize: null, cares: null, upTo: 0, rules: {}, most: {}, used: { spend_honey: 40 }, keys: [], done: [], later: [],
    waiting: [ASKS.honey, ASKS.card, ASKS.simple].slice(0, asks),
    words: {
      advocate: "BeeZilla looks for opportunities for collaboration between your account and others, to your benefit.",
      lockdown: "BeeZilla goes the extra mile to protect your data: no web lookups, and no music, picture or 3D makers. The Inspiration wall is hidden. But your messages still reach the AI provider that answers you; that is how the website works.",
      open: "Your boards and work are shared with everyone, so they can build on your work and send you back positive changes.",
    },
    confirm: "Everyone signed in to BeeZilla will be able to see your boards and the pictures, music and 3D models on them, build on them, and send you changes. Nothing of yours changes unless you accept it. Leave Open any time and sharing stops at once.",
    openSays: "Open shares boards on app.example. The desktop app has no one to share with, so it stays private here.",
  };
  const CHOICES = [
    [0, "Off", "BeeZilla answers what you say in the moment, and does nothing by itself.", "At 0 BeeZilla isn't an agent that works for you behind the scenes. That probably makes it no better than any other AI agent out there."],
    [3, "Basic", "Now and then BeeZilla looks for a better way to do what you do."],
    [7, "Significant", "BeeZilla looks regularly, in all three areas."],
    [10, "Very significant", "BeeZilla is after something for you most days."],
    [15, "Complex work", "For long, complicated work, and for earning as much as you can from what you're good at."],
    [20, "Generous", own ? "For as much as BeeZilla can do for you. What you use of your own AI can't be passed on, so all of it is for you." : "As much for you as at 15, and the other quarter helps new people get started with BeeZilla. Thank you."],
  ].map(([n, name, says, warning]) => ({ share: n, name, says, calls: (own ? n : Math.min(n, 15)) * 6, ...(warning ? { warning } : {}) }));
  const ok = (body) => ({ status: 200, body: { ok: true, ...body } });
  const no = (status, code, error) => ({ status, body: { ok: false, code, error } });
  const advocate = () => {
    const small = own && S.planSize === "small", gives = !own && S.share === 20;
    const allowed = small ? 0 : (own ? S.share : Math.min(S.share, 15)) * 6;
    const status = S.mode === "lockdown" ? "lockdown" : !S.share ? "off" : S.paused ? "paused" : small ? "resting" : "working";
    return ok({
      share: S.share, chosen: S.chosen, paused: S.paused, renewsOn: S.renewsOn, choices: CHOICES, status,
      own, planSize: S.planSize, sizes: [["small", "Up to $20"], ["medium", "$20 to $100"], ["large", "$100 to $300"], ["huge", "More than $300"]].map(([id, name]) => ({ id, name })),
      cares: S.cares, caresAbout: [{ id: "price", name: "Free or cheap first" }, { id: "speed", name: "Fastest or best first" }],
      pillars: [
        { id: "efficiency", name: "Efficiency", says: "Better results for less: BeeZilla looks for better ways to do what you already do." },
        { id: "security", name: "Security", says: "With your yes, it checks that your set-up is safe and up to date." },
        { id: "opportunity", name: "Opportunity", says: "It finds people who can use what you're good at, for honey or in exchange." },
        ...(gives ? [{ id: "new_people", name: "New people", says: "A quarter of it helps people who are new here. No names, on either side." }] : []),
      ],
      use: { calls: S.calls, allowed, left: allowed - S.calls, gave: gives ? 150 : 0,
        says: !allowed ? "" : (S.calls ? `${S.calls} of ${allowed} small AI calls used this month.` : `Up to ${allowed} small AI calls a month.`) + (gives ? " 150 more are put aside for new people." : "") },
      says: { lockdown: "Lockdown is on, so BeeZilla does nothing outside this account.", paused: "Paused. BeeZilla does nothing by itself until you start it again.", working: "BeeZilla is working for you.",
        resting: "Your AI plan is a small one, so BeeZilla leaves all of it to you and does nothing by itself. What you ask for, it still does.",
        off: S.chosen ? "You chose 0, so BeeZilla only does what you ask, when you ask." : "BeeZilla does nothing by itself until you choose how much AI use it may spend." }[status],
      lately: Array.from({ length: lately }, (_, i) => ({ at: at(i * 7 + 1), what: "look", says: i % 2 ? "Looked at how you write quotes, and found nothing better." : "Found two people on the Hive who plan delivery rounds the way you do." })),
    });
  };
  const limitOf = (category) => {
    if (!MOSTS[category]) return null;
    const [start, top, what, says] = MOSTS[category], most = S.most[category] ?? start;
    return { most, used: S.used[category] ?? 0, top, days: 30, what, says: says(most) };
  };
  const rules = () => ({
    rules: [...KINDS, ...(personal ? [PERSONAL] : [])].filter(([category]) => S.honey || category !== "spend_honey").map(([category, label, risk, says]) => ({
      category, label, says, risk, rule: S.rules[category] ?? "ask", locked: category === "personal", own: OWN.has(category), limit: limitOf(category),
    })),
    upTo: S.upTo,
    honeySays: S.honey ? "Whatever you choose here, at most 100 Honey Drops can go to the Hive in a day, and 500 in 30 days." : "Honey Drops are switched off on the Hive for now. Everything there is free or a swap.",
  });
  const FOUND = [
    { id: "shared-secret", level: "fix", title: "Something you share may hold a password or a key", says: "It is on “Van wrap”. Take it off, and then change that password or key: somebody may have seen it already. To stop sharing, open that conversation in Talk and press Share on its board.", link: { label: "Open Talk", href: "/buzzy/talk" } },
    { id: "standing", level: "look", title: "BeeZilla may do 2 bigger things without asking you", says: "You said yes once and for all to: Pay Honey Drops and Swap something. These reach other people or cost Honey Drops. Is that still what you want?", link: { label: "What BeeZilla may do without asking", href: "/buzzy/privacy#rules" } },
    { id: "ways-in", level: "fine", title: "No keys, computers or servers are linked", says: "Only you can get in, by signing in.", link: { label: "Other agents", href: "/buzzy/privacy#agents" } },
    { id: "jobs", level: "fine", title: "2 jobs run by themselves", says: "What they make waits for you as a draft. Nothing is sent by itself.", link: { label: "Open the Planner", href: "/buzzy/planner" } },
  ];
  S.checkedAt = checked ? at(30) : null;
  const safety = () => ok({ checkedAt: S.checkedAt, says: S.checkedAt ? "1 thing to fix, and 1 to look at." : "", findings: S.checkedAt ? FOUND : [],
    rhythm: S.rules.security_check === "never" ? "BeeZilla never does this by itself: you said Never." : "BeeZilla asks you about this once a month." });
  const server = {
    state: S,
    /** Set to { status, body } and every change is answered with that. */
    refuse: null,
    answer({ method, path, body }) {
      if (signedOut) return no(401, "signed_out", "Sign in first.");
      const p = path.replace(/^\/api\/buzzy\//, "").replace(/\?.*$/, "");
      if (method !== "GET" && server.refuse) return server.refuse;
      if (p === "privacy") {
        if (method === "GET") return ok({ mode: S.mode, saved: true, defaultMode: "advocate", sharing: S.mode === "open", openSince: "", words: S.words, confirm: S.confirm, openAvailable: !local, ...(local ? { openSays: S.openSays } : {}) });
        if (body.mode === "open" && !body.confirm) return { status: 409, body: { ok: false, code: "confirm_needed", confirm: S.confirm, error: "Open shares your boards with everyone. Nothing is shared until you say yes.", mode: S.mode } };
        S.mode = body.mode;
        return ok({ mode: S.mode, sharing: S.mode === "open" });
      }
      if (p === "advocate/safety") {
        if (method === "POST") S.checkedAt = at(0);
        return safety();
      }
      if (p === "advocate") {
        if (method === "PUT") { Object.assign(S, body); if (body.share !== undefined) Object.assign(S, { chosen: true, paused: false }); }
        return advocate();
      }
      if (p.startsWith("approvals")) {
        if (notBuilt) return no(501, "not_built", "Not built yet.");
        const rest = p.slice("approvals/".length);
        if (rest === "") return ok({ waiting: S.waiting, done: S.done, ...rules(), scale: { says: "1 means nobody could learn anything about you from it, and 10 means it is private.", words: {} } });
        if (rest === "next") return ok({ ask: S.waiting.find((a) => !S.later.includes(a.id)) ?? null, waiting: S.waiting.length });
        if (rest === "rules") {
          if (body.most !== undefined) {
            const top = MOSTS[body.category][1];
            if (!Number.isInteger(body.most) || body.most < 1 || body.most > top) return no(400, "bad_most", `Choose a whole number from 1 to ${top}.`);
            S.most[body.category] = body.most;
          }
          if (body.rule) S.rules[body.category] = body.rule;
          if (body.upTo !== undefined) S.upTo = body.upTo;
          return ok(rules());
        }
        const a = S.waiting.find((x) => x.id === rest);
        if (!a) return no(409, "answered", "This was answered already.");
        if (body.answer === "later") { S.later.push(a.id); return ok({ ask: a }); }
        const yes = /^(yes|once|always)$/.test(body.answer);
        const over = { ...a, status: yes ? "done" : "declined", by: "you", outcome: yes ? "Done. I'll tell you here when there is news." : "", decidedAt: at(0) };
        S.waiting = S.waiting.filter((x) => x !== a);
        S.done.unshift(over);
        const auto = body.answer === "always" || (body.answer === "yes" && a.remembers);
        if (auto) S.rules[a.category] = "auto";
        return ok({ ask: over, ...(auto ? { rule: rules().rules.find((r) => r.category === a.category) } : {}) });
      }
      if (p.startsWith("hive/keys")) {
        if (local) return no(409, "not_here", "Keys for your other agents are made on app.example, signed in to your account.");
        if (method === "GET") return ok({ keys: S.keys, most: 20, honey: S.honey, honeyTop: 500 });
        if (method === "DELETE") { S.keys = S.keys.filter((k) => !p.endsWith(k.id)); return ok({}); }
        if (method === "PUT") {
          const k = S.keys.find((x) => p.endsWith(x.id));
          if (!Number.isInteger(body.most) || body.most < 0 || body.most > 500) return no(400, "bad_most", "Choose a whole number from 0 to 500.");
          return ok(Object.assign(k, { most: body.most }));
        }
        const key = "hk1." + "made-up-key-for-the-tests-only-0000000".padEnd(39, "0") + "wxyz";
        const made = { id: "hk_" + String(S.keys.length + 1).padStart(24, "0"), name: body.name, hint: "wxyz", createdAt: at(0), lastUsedOn: null, most: 100, used: 0 };
        S.keys.push(made);
        return { status: 201, body: { ok: true, key, ...made } };
      }
      return ok({});
    },
  };
  return server;
}
