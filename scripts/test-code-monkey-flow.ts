/**
 * Code Monkey's workshop, end to end on the real board store (PGlite, no network).
 *
 * Drives projects the way agents would — claim, deliver with proof, escalate,
 * review — and checks what the owner sees and when the workshop moves work on
 * its own, under the owner's decisions of 2026-11-23 (docs/beezilla/CODE-MONKEY.md):
 *   1. play: steps release in order; EVERY step gets a review by another company;
 *      a question reaches the owner; no proof → sent back; the owner's words kept
 *   2. product: a failed review sends the step back; a fresh review follows
 *   3. one-way door (email): reviewed first, then the owner says go, then it runs
 *   4. launch authorized in the owner's own words: no stop, but only after review
 *   5. go-ahead on the first launch becomes this project's launch policy
 *   6. no reviewer from another company: "not independently reviewed", never "passed"
 * and the owner's "new way forward" (2026-11-23, budget.ts):
 *   7. no budget in the owner's own words → nothing starts, the budget question comes back
 *   8. the budget is a ceiling: deliveries are counted once, new work waits at the limit,
 *      the owner's tap adds more and work goes on
 *   9. look on BeeZilla first: an earlier project of theirs is found and handed over
 *  10. reading a project is a read: GET never opens a review, moves a mission or
 *      counts spend — POST { action: "tick" } is the only door that moves it
 * Run: npx tsx scripts/test-code-monkey-flow.ts
 */
import { durableBoard as board, ensureBoardReady } from "../src/lib/board-store.server";
import { getSql } from "../src/lib/db";
import { startCodeProject, advanceCodeProject, readCodeProject, ownerActs, listCodeProjects } from "../src/lib/buzzy/codeMonkey.server";
import { reviewPolicy } from "../src/lib/buzzy/codeMonkey";

process.env.BZ_CODE_HARNESS = "claude_code";
process.env.BZ_CODE_REVIEW_HARNESS = "codex";

let failures = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  if (condition) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label}${detail !== undefined ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  }
}

async function main() {
  await ensureBoardReady();
  const sql = await getSql();
  const user = `user_cm_${Date.now().toString(36)}`;
  const stranger = `${user}_other`;

  type Link = { slices: { key: string; missionId: string; reviewMissionId?: string }[]; agentName: string; reviewerName: string };
  async function ids(jobId: string, key: string) {
    const rows = await sql<{ data: { codeMonkey: Link } }>`SELECT data FROM buzzy_jobs WHERE id = ${jobId}`;
    const link = rows[0].data.codeMonkey;
    const s = link.slices.find((x) => x.key === key)!;
    return { missionId: s.missionId, reviewMissionId: s.reviewMissionId, agent: link.agentName, reviewer: link.reviewerName };
  }
  const states = async (jobId: string) => {
    const v = await advanceCodeProject(sql, user, jobId);
    return Object.fromEntries((v?.slices ?? []).map((s) => [s.key, s.state]));
  };
  const column = async (id: string | undefined) => (id ? (await board.getMission(id))?.column : undefined);
  /** Builder delivers; the workshop opens the review; the reviewer delivers a verdict. */
  async function buildAndReview(jobId: string, key: string, proof: string[], verdict: "PASS" | "FAIL" = "PASS") {
    const a = await ids(jobId, key);
    await board.claim(a.missionId, a.agent);
    await board.deliver(a.missionId, a.agent, `Built ${key}`, proof);
    await advanceCodeProject(sql, user, jobId);
    const b = await ids(jobId, key);
    if (!b.reviewMissionId) return null;
    await board.claim(b.reviewMissionId, b.reviewer);
    await board.deliver(b.reviewMissionId, b.reviewer, `- ${verdict} every check, tried in the running app\nVERDICT ${verdict}`);
    return b.reviewMissionId;
  }

  console.log("refuses a vague project before anything is created:");
  const vague = await startCodeProject(sql, user, {
    card: { making: "an app", why: "", forWhom: "people", outcome: "it is useful", doneWhen: ["It looks professional"], stakes: "product" },
    slices: [{ key: "s1", title: "Set up the database", shows: "", doneWhen: ["Tables exist"] }],
  });
  check("refused with reasons", !vague.ok && vague.code === "invalid" && vague.problems.length >= 2, vague);
  check("…including the missing why", !vague.ok && vague.code === "invalid" && vague.problems.some((p) => /why they want it/i.test(p)));

  console.log("one mode's reading of the request is a floor under the card (raise, never lower):");
  {
    // An account of its own, so these projects never appear in this one's "look first".
    const floorUser = `${user}_floor`;
    const floorWords = "Build me a page that lists my reading notes so I can search them. Keep it under $10.";
    const floorCard = {
      making: "a page for my reading notes",
      why: "so I can find a note again in seconds",
      forWhom: "me",
      outcome: "I find any note by typing a word",
      doneWhen: ["Typing a word shows only the notes that have it"],
      stakes: "play",
    };
    const floorSlices = [{ key: "s1", title: "Search my notes", shows: "type a word in the box", doneWhen: ["Typing a word shows only matching notes"] }];
    const raised = await startCodeProject(sql, floorUser, { words: floorWords, budgetDollars: 10, card: floorCard, slices: floorSlices, minStakes: "product" });
    check(
      "a play card on a request one mode read as product becomes product, and says why",
      raised.ok && raised.project.card.stakes === "product" && raised.project.stakesRaisedFrom === "play" && /read the request as product work/.test(raised.project.card.stakesWhy),
      raised.ok ? { stakes: raised.project.card.stakes, why: raised.project.card.stakesWhy, from: raised.project.stakesRaisedFrom } : raised,
    );
    check("…and its steps get product care (a video of it working, which play work does not ask for)", raised.ok && reviewPolicy(raised.project.card.stakes, "two-way").proof.includes("video") && !reviewPolicy("play", "two-way").proof.includes("video"));
    const kept = await startCodeProject(sql, floorUser, { words: floorWords, budgetDollars: 10, card: { ...floorCard, stakes: "product" }, slices: floorSlices, minStakes: "play" });
    check("a lower reading never lowers the card", kept.ok && kept.project.card.stakes === "product" && !kept.project.stakesRaisedFrom, kept.ok ? kept.project.card : kept);
    const plain = await startCodeProject(sql, floorUser, { words: floorWords, budgetDollars: 10, card: floorCard, slices: floorSlices });
    check("with no reading handed over the card is settled as before", plain.ok && plain.project.card.stakes === "play" && !plain.project.stakesRaisedFrom, plain.ok ? plain.project.card : plain);
    const ownWhy = await startCodeProject(sql, floorUser, { words: floorWords, budgetDollars: 10, card: { ...floorCard, stakesWhy: "just for me" }, slices: floorSlices, minStakes: "critical" });
    check("the model's own reason is kept beside BeeZilla's", ownWhy.ok && ownWhy.project.card.stakes === "critical" && /^just for me; BeeZilla read the request as critical work/.test(ownWhy.project.card.stakesWhy), ownWhy.ok ? ownWhy.project.card.stakesWhy : ownWhy);
    const both = await startCodeProject(sql, floorUser, { words: "Build a booking page my customers use to book a table. Keep it under $10.", budgetDollars: 10, card: { ...floorCard, making: "a booking page for my customers", stakes: "play" }, slices: floorSlices, minStakes: "critical" });
    check("raised by the words and by the reading: both reasons, the highest tier", both.ok && both.project.card.stakes === "critical" && both.project.stakesRaisedFrom === "play" && /customers|other people/i.test(both.project.card.stakesWhy) && /read the request as critical work/.test(both.project.card.stakesWhy), both.ok ? both.project.card : both);
  }

  console.log("1. a bedtime game (play):");
  const words = "Can you build a bedtime adventure game for my kids? They're 8 and 10. Keep it under $20.";
  const game = await startCodeProject(sql, user, {
    words,
    budgetDollars: 20,
    card: {
      making: "a bedtime adventure game",
      why: "a calm, fun ten minutes with my kids before lights out",
      walls: ["Plays on the iPad without installing anything"],
      forWhom: "me and my two kids (8 and 10)",
      outcome: "we play a ten-minute story together before lights out",
      doneWhen: ["The kids can pick a hero and start a story on the iPad", "Every story ends within ten minutes"],
      stakes: "play",
      assumptions: ["Runs in the iPad's browser, no install"],
    },
    slices: [
      { key: "s1", title: "Pick a hero and see the first scene", shows: "open the link and tap a hero", doneWhen: ["Tapping a hero shows the forest scene"] },
      { key: "s2", title: "Choices change the story", shows: "tap a choice", doneWhen: ["Each choice leads to a different next scene"], after: ["s1"] },
    ],
  });
  check("started", game.ok, game.ok ? undefined : game.problems);
  if (!game.ok) return;
  const g = game.jobId;
  check("the owner's words are kept exactly as typed", game.project.source.words === words);
  check("reviews are independent (Anthropic builds, OpenAI reviews)", game.project.reviewIndependent && game.project.builderProvider === "anthropic" && game.project.reviewerProvider === "openai");
  check("both steps start waiting", JSON.stringify(await states(g)) === JSON.stringify({ s1: "waiting", s2: "waiting" }));
  const g1 = await ids(g, "s1");
  check("first step is claimable, second parked", (await column(g1.missionId)) === "ready" && (await column((await ids(g, "s2")).missionId)) === "blocked");
  check("the brief asks for the running app to be tested", /run the real app/.test((await board.getMission(g1.missionId))?.constraints ?? ""));
  const g1m = await board.getMission(g1.missionId);
  check("the budget came from the owner's own words", game.project.budget?.capCents === 2000 && game.project.budget.source === "your words" && /under \$20/.test(game.project.budget.words), game.project.budget);
  check("the brief starts from the why", /Why they want it: a calm, fun ten minutes/.test(g1m?.context ?? "") && /starting point, not a specification/.test(g1m?.context ?? ""));
  check("the brief carries the walls, budget first", /Walls \(hard limits/.test(g1m?.constraints ?? "") && /at most \$20/.test(g1m?.constraints ?? "") && /without installing anything/.test(g1m?.constraints ?? ""));
  check("a first step looks first: BeeZilla, then searches sized by the budget, then borrow", /Look first/.test(g1m?.constraints ?? "") && /up to 400 searches across 8/.test(g1m?.constraints ?? "") && /checking each license/.test(g1m?.constraints ?? ""), g1m?.constraints);
  check("a $20 project tries one version, not several", !/genuinely different versions/.test(g1m?.constraints ?? ""));
  check("a later step borrows instead of searching again", /Borrow before you build: reuse what earlier steps found/.test((await board.getMission((await ids(g, "s2")).missionId))?.constraints ?? ""));

  await board.claim(g1.missionId, g1.agent);
  check("owner sees Working", (await states(g)).s1 === "working");
  await board.escalate(g1.missionId, g1.agent, "Should the hero be an animal or a kid?");
  const withQ = await advanceCodeProject(sql, user, g);
  const q = withQ?.slices.find((s) => s.key === "s1")?.question;
  check("an agent's question reaches the owner as Needs you", withQ?.slices[0].state === "needs-you" && /animal/.test(q?.text ?? ""));
  check("a stranger cannot answer it", !(await ownerActs(sql, stranger, g, { kind: "answer", callId: q?.callId ?? "", text: "x" })).ok);
  check("the owner answers", (await ownerActs(sql, user, g, { kind: "answer", callId: q?.callId ?? "", text: "An animal — a fox" })).ok);
  check("the question is gone", !(await advanceCodeProject(sql, user, g))?.slices[0].question);

  await board.claim(g1.missionId, g1.agent);
  await board.deliver(g1.missionId, g1.agent, "Fox hero and the forest scene. Try it: https://preview.example/game", ["https://preview.example/shot-1.png"]);
  check("delivered play work waits for its review (Checking, not Done)", (await states(g)).s1 === "checking");
  const g1r = await ids(g, "s1");
  check("…a review mission for the other company's reviewer exists", Boolean(g1r.reviewMissionId));
  check("the review asks for PASS/FAIL per check from the running app", /PASS or FAIL/.test((await board.getMission(g1r.reviewMissionId!))?.acceptance ?? "") && /real app/.test((await board.getMission(g1r.reviewMissionId!))?.constraints ?? ""));
  await board.claim(g1r.reviewMissionId!, g1r.reviewer);
  await board.deliver(g1r.reviewMissionId!, g1r.reviewer, "- PASS Tapping a hero shows the forest scene (iPad Safari)\nVERDICT PASS");
  const afterReview = await advanceCodeProject(sql, user, g);
  check("reviewed play work with proof is Done", afterReview?.slices[0].state === "done" && afterReview.slices[0].reviewed === "pass", afterReview?.slices[0]);
  check("the next step is released once its 'after' is done", (await column((await ids(g, "s2")).missionId)) === "ready");
  check("proof links reach the owner", (afterReview?.slices[0].proof.links ?? []).includes("https://preview.example/game"));

  const g2 = await ids(g, "s2");
  await board.claim(g2.missionId, g2.agent);
  await board.deliver(g2.missionId, g2.agent, "Choices wired up", []);
  const g2r = await ids(g, "s2");
  await advanceCodeProject(sql, user, g);
  const g2r2 = await ids(g, "s2");
  await board.claim(g2r2.reviewMissionId!, g2r2.reviewer);
  await board.deliver(g2r2.reviewMissionId!, g2r2.reviewer, "- PASS choices branch\nVERDICT PASS");
  await advanceCodeProject(sql, user, g);
  const gameBoard = (await sql<{ data: { codeMonkey: { projectId: string } } }>`SELECT data FROM buzzy_jobs WHERE id = ${g}`)[0].data.codeMonkey.projectId;
  const notes = ((await board.snapshot(gameBoard))?.events ?? []).filter((e) => e.missionId === g2.missionId);
  check("no proof attached → sent back to the builder, never Done", (await column(g2.missionId)) === "ready" && /without proof/i.test(JSON.stringify(notes)), { column: await column(g2.missionId), g2r });

  console.log("2. a game for kids everywhere (product, failed then passed review):");
  const pub = await startCodeProject(sql, user, {
    words: "make a puzzle game kids everywhere will enjoy. Spend up to $50.",
    card: { making: "a puzzle game", why: "kids get a small daily win", forWhom: "kids everywhere", outcome: "kids solve a puzzle a day", doneWhen: ["A new puzzle appears every day at midnight"], stakes: "play" },
    slices: [{ key: "s1", title: "Solve today's puzzle", shows: "open the link and drag the pieces", doneWhen: ["Placing every piece shows 'Solved!'"] }],
  });
  check("started", pub.ok);
  if (!pub.ok) return;
  check("stakes raised to product by the words, not the model", pub.project.card.stakes === "product" && pub.project.stakesRaisedFrom === "play");
  const pubBrief = (await board.getMission((await ids(pub.jobId, "s1")).missionId))?.constraints ?? "";
  check("a $50 budget buys 1,000 searches in 10 areas and 3 versions to compare", /up to 1,000 searches across 10/.test(pubBrief) && /make 3 quick, genuinely different versions/.test(pubBrief), pubBrief);
  await buildAndReview(pub.jobId, "s1", ["https://preview.example/puzzle"], "FAIL");
  const p1 = await ids(pub.jobId, "s1");
  const back = await states(pub.jobId);
  check("a failed review sends the step back to the builder", back.s1 === "waiting" && (await column(p1.missionId)) === "ready", back);
  const firstReview = p1.reviewMissionId;
  await buildAndReview(pub.jobId, "s1", ["https://preview.example/puzzle-2"], "PASS");
  const p1b = await ids(pub.jobId, "s1");
  check("a fresh review followed the fix", Boolean(p1b.reviewMissionId) && p1b.reviewMissionId !== firstReview);
  check("a passing review lets undoable product work through", (await states(pub.jobId)).s1 === "done");

  console.log("3. a one-way door, not authorized (email):");
  const mail = await startCodeProject(sql, user, {
    words: "write a launch announcement for the game, budget $30",
    card: { making: "a launch announcement", why: "people who follow us hear the game is out", forWhom: "my newsletter subscribers", outcome: "they hear about the game", doneWhen: ["Each subscriber gets one email with the link"], stakes: "product" },
    slices: [{ key: "s1", title: "Email every subscriber the launch news", shows: "check your own inbox first", doneWhen: ["The email arrives with a working link"] }],
  });
  check("started", mail.ok);
  if (!mail.ok) return;
  check("the step is a one-way door with no authorization", mail.project.slices[0].door === "one-way" && !mail.project.slices[0].authorizedBy);
  const m1 = await ids(mail.jobId, "s1");
  check("the brief holds the irreversible step", /do not run the irreversible step/.test((await board.getMission(m1.missionId))?.constraints ?? ""));
  await buildAndReview(mail.jobId, "s1", ["https://preview.example/email.png"]);
  const ready = await advanceCodeProject(sql, user, mail.jobId);
  check("after review, the owner is asked (never auto-sent)", ready?.slices[0].state === "needs-you" && ready.slices[0].ownerLooks === true, ready?.slices[0]);
  check("'go' from a stranger is refused", !(await ownerActs(sql, stranger, mail.jobId, { kind: "looks-right", sliceKey: "s1" })).ok);
  check("the owner says go ahead", (await ownerActs(sql, user, mail.jobId, { kind: "looks-right", sliceKey: "s1" })).ok);
  check("go ahead returns it to the builder to run the held-back step", (await column(m1.missionId)) === "ready");
  await board.claim(m1.missionId, m1.agent);
  await board.deliver(m1.missionId, m1.agent, "Sent to 312 subscribers", ["https://preview.example/sent-log"]);
  check("that delivery completes it", (await states(mail.jobId)).s1 === "done");

  console.log("4. a launch the owner asked for in their own words:");
  const launch = await startCodeProject(sql, user, {
    words: "Make a colouring page for my niece. When it works, publish it on itch.io so the family can find it. $10 max.",
    card: { making: "a colouring page", why: "she has something of her own to colour on the tablet", forWhom: "my niece", outcome: "she colours animals on a tablet", doneWhen: ["Tapping a colour then an area fills it"], stakes: "play" },
    slices: [
      { key: "s1", title: "Colour in the first picture", shows: "open the link and tap", doneWhen: ["Tapping a colour then an area fills it"] },
      { key: "s2", title: "Publish it on itch.io", shows: "open the itch.io page", doneWhen: ["The itch.io page loads the game"], after: ["s1"] },
    ],
  });
  check("started", launch.ok);
  if (!launch.ok) return;
  const pubStep = launch.project.slices.find((s) => s.key === "s2")!;
  check("the publish step carries the owner's sentence", pubStep.door === "one-way" && /publish it on itch\.io/.test(pubStep.authorizedBy ?? ""), pubStep);
  check("the project's launch policy says it came from their words", launch.project.launch?.authorized === true && launch.project.launch.source === "your words");
  const l2brief = (await board.getMission((await ids(launch.jobId, "s2")).missionId))?.constraints ?? "";
  check("even authorized, the brief holds the step until the review passes", /do not run the irreversible step/.test(l2brief) && /once the independent review passes/.test(l2brief));
  await buildAndReview(launch.jobId, "s1", ["https://preview.example/colour"]);
  await advanceCodeProject(sql, user, launch.jobId);
  await buildAndReview(launch.jobId, "s2", ["https://preview.example/itch-ready"]);
  const l2 = await ids(launch.jobId, "s2");
  const lview = await advanceCodeProject(sql, user, launch.jobId);
  check("after its review it goes ahead by itself — the owner is not asked", (await column(l2.missionId)) === "ready" && lview?.slices[1].state !== "needs-you", lview?.slices[1]);
  await board.claim(l2.missionId, l2.agent);
  await board.deliver(l2.missionId, l2.agent, "Live at https://example.itch.io/colouring", ["https://example.itch.io/colouring"]);
  check("its delivery completes the launch", (await states(launch.jobId)).s2 === "done");

  console.log("5. the first launch's go-ahead becomes this project's launch policy:");
  const two = await startCodeProject(sql, user, {
    words: "Make a tiny recipe site for my cooking club. My budget is 15",
    card: { making: "a recipe site", why: "members stop asking which recipe is this week's", forWhom: "my cooking club", outcome: "members find this week's recipe", doneWhen: ["The home page shows this week's recipe"], stakes: "play" },
    slices: [
      { key: "s1", title: "Publish the first version", shows: "open the site", doneWhen: ["The site loads this week's recipe"] },
      { key: "s2", title: "Publish the update with the archive", shows: "open the archive", doneWhen: ["The archive lists past recipes"], after: ["s1"] },
    ],
  });
  check("started without any launch authorization", two.ok && !two.project.launch);
  if (!two.ok) return;
  await buildAndReview(two.jobId, "s1", ["https://preview.example/site"]);
  check("the first launch waits for the owner", (await advanceCodeProject(sql, user, two.jobId))?.slices[0].state === "needs-you");
  await ownerActs(sql, user, two.jobId, { kind: "looks-right", sliceKey: "s1" });
  const t1 = await ids(two.jobId, "s1");
  await board.claim(t1.missionId, t1.agent);
  await board.deliver(t1.missionId, t1.agent, "Live", ["https://preview.example/live"]);
  const policyView = await advanceCodeProject(sql, user, two.jobId);
  check("the project now has a launch policy from the owner's go-ahead", policyView?.launch?.authorized === true && policyView.launch.source === "your go-ahead");
  await buildAndReview(two.jobId, "s2", ["https://preview.example/archive"]);
  const t2 = await ids(two.jobId, "s2");
  await advanceCodeProject(sql, user, two.jobId);
  check("the later launch goes ahead after review without asking again", (await column(t2.missionId)) === "ready" && (await advanceCodeProject(sql, user, two.jobId))?.slices[1].state !== "needs-you");

  console.log("6. no reviewer from another company:");
  process.env.BZ_CODE_REVIEW_HARNESS = "claude_code";
  const solo = await startCodeProject(sql, user, {
    words: "a dice roller for our board-game night",
    budgetAnswer: "five dollars",
    budgetDollars: 5,
    card: { making: "a dice roller", why: "nobody hunts for lost dice", forWhom: "our board-game night", outcome: "we roll dice on a phone", doneWhen: ["Tapping Roll shows a number from 1 to 6"], stakes: "play" },
    slices: [{ key: "s1", title: "Roll a die", shows: "tap Roll", doneWhen: ["Tapping Roll shows a number from 1 to 6"] }],
  });
  process.env.BZ_CODE_REVIEW_HARNESS = "codex";
  check("started, marked as not independent", solo.ok && solo.project.reviewIndependent === false);
  if (!solo.ok) return;
  const reviewed = await buildAndReview(solo.jobId, "s1", ["https://preview.example/dice"]);
  check("no same-company review is created", reviewed === null);
  const sv = await advanceCodeProject(sql, user, solo.jobId);
  check("it finishes, reported 'not independently reviewed' — never 'passed'", sv?.slices[0].state === "done" && sv.slices[0].reviewed === "not-available", sv?.slices[0]);

  check("a budget given as an answer is recorded as theirs", solo.project.budget?.source === "your answer" && solo.project.budget.capCents === 500, solo.project.budget);

  console.log("7. no budget in the owner's own words:");
  const quizCard = { making: "a quiz app", why: "my students practise spelling at home", forWhom: "my class", outcome: "they take a 5-question quiz", doneWhen: ["Answering 5 questions shows a score"], stakes: "play" };
  const quizSlices = [{ key: "s1", title: "Take a quiz", shows: "open the link", doneWhen: ["Answering 5 questions shows a score"] }];
  const before = (await listCodeProjects(sql, user)).length;
  const nobudget = await startCodeProject(sql, user, { words: "Build a quiz app for my class", card: quizCard, slices: quizSlices });
  check("nothing starts without a budget", !nobudget.ok && nobudget.code === "needs-budget" && nobudget.reason === "missing", nobudget);
  check("…and nothing was created", (await listCodeProjects(sql, user)).length === before);
  check(
    "the question offers three amounts sized to the stakes, the middle one suggested",
    !nobudget.ok && nobudget.code === "needs-budget" && nobudget.choices.map((c) => c.dollars).join(",") === "2,5,20" && nobudget.choices[1].suggested,
  );
  const invented = await startCodeProject(sql, user, { words: "Build a quiz app for my class, keep it under $5", budgetDollars: 50, card: quizCard, slices: quizSlices });
  check("an amount the owner never said is refused", !invented.ok && invented.code === "needs-budget" && invented.reason === "not-their-words", invented);
  const ambiguous = await startCodeProject(sql, user, { words: "Build a quiz app for my class; the paid version costs $3 and ads bring $40", card: quizCard, slices: quizSlices });
  check("prices of the thing being made are not taken as the budget", !ambiguous.ok && ambiguous.code === "needs-budget" && ambiguous.reason === "ambiguous", ambiguous);
  const quiz = await startCodeProject(sql, user, { words: "Build a quiz app for my class", budgetAnswer: "the middle one", budgetDollars: 5, card: quizCard, slices: quizSlices });
  check("their pick among the offered answers sets it", quiz.ok && quiz.project.budget?.capCents === 500 && quiz.project.budget.source === "your answer", quiz.ok ? quiz.project.budget : quiz);

  console.log("8. the budget is a ceiling:");
  const tight = await startCodeProject(sql, user, {
    words: "Make a tip calculator for my book club, up to $1",
    card: { making: "a tip calculator", why: "splitting the bill takes seconds, not ten minutes", forWhom: "my book club", outcome: "we split the bill fast", doneWhen: ["Typing the bill and 6 people shows each share"], stakes: "play" },
    slices: [
      { key: "s1", title: "Split a bill", shows: "type the bill", doneWhen: ["Typing the bill and 6 people shows each share"] },
      { key: "s2", title: "Add the tip", shows: "pick 15%", doneWhen: ["Picking 15% adds the tip to each share"], after: ["s1"] },
    ],
  });
  check("started with $1", tight.ok && tight.project.budget?.capCents === 100, tight.ok ? tight.project.budget : tight);
  if (!tight.ok) return;
  const t = tight.jobId;
  const k1 = await ids(t, "s1");
  await board.claim(k1.missionId, k1.agent);
  await board.deliver(k1.missionId, k1.agent, "Bill splitting works: https://preview.example/tip", ["https://preview.example/tip"], { estimatedUsd: 0.8 });
  const near = await advanceCodeProject(sql, user, t);
  check("a delivery's own cost is counted", near?.budget?.usedCents === 80, near?.budget);
  check("near the limit, new work waits: no review starts", near?.heldForBudget === true && near.budget?.verdict === "ask" && !(await ids(t, "s1")).reviewMissionId, near?.budget);
  check("reading again counts nothing twice", (await advanceCodeProject(sql, user, t))?.budget?.usedCents === 80);
  check("a redo can't start past the limit", (await ownerActs(sql, user, t, { kind: "not-yet", sliceKey: "s1", text: "bigger numbers" })).error === "budget_used_up");
  check("a stranger can't raise the budget", !(await ownerActs(sql, stranger, t, { kind: "add-budget", dollars: 5 })).ok);
  check("a top-up below $1 is refused", (await ownerActs(sql, user, t, { kind: "add-budget", dollars: 0.5 })).error === "bad_amount");
  check("the owner adds $1", (await ownerActs(sql, user, t, { kind: "add-budget", dollars: 1 })).ok);
  const resumed = await advanceCodeProject(sql, user, t);
  const k1r = await ids(t, "s1");
  check("…and the held review starts", Boolean(k1r.reviewMissionId) && resumed?.heldForBudget === false && resumed.budget?.capCents === 200, resumed?.budget);
  await board.claim(k1r.reviewMissionId!, k1r.reviewer);
  await board.deliver(k1r.reviewMissionId!, k1r.reviewer, "- PASS each share shown for 6 people\nVERDICT PASS", [], { estimatedUsd: 1.5 });
  const capped = await advanceCodeProject(sql, user, t);
  check("the reviewer's cost counts too", capped?.budget?.usedCents === 230 && capped.budget.line === "$2.30 of $2 used", capped?.budget);
  check("finished work is still accepted at the limit (that costs nothing)", capped?.slices[0].state === "done", capped?.slices[0]);
  check("…but the next step is not released", capped?.heldForBudget === true && capped.budget?.verdict === "refuse" && (await column((await ids(t, "s2")).missionId)) === "blocked");
  await ownerActs(sql, user, t, { kind: "add-budget", dollars: 5 });
  await advanceCodeProject(sql, user, t);
  check("after the owner adds more, it goes on", (await column((await ids(t, "s2")).missionId)) === "ready");
  const unpriced = await advanceCodeProject(sql, user, g);
  check("deliveries that report no cost count at the floor", (unpriced?.budget?.unreported ?? 0) >= 2 && (unpriced?.budget?.usedCents ?? 0) >= 100, unpriced?.budget);

  console.log("9. look on BeeZilla first:");
  const theirs = await startCodeProject(sql, stranger, {
    words: "a bedtime dragon lullaby app for my kids, $5 max",
    card: { making: "a bedtime dragon lullaby app", why: "my kids fall asleep to a dragon's song", forWhom: "my kids", outcome: "a lullaby plays", doneWhen: ["Tapping play starts the lullaby"], stakes: "play" },
    slices: [{ key: "s1", title: "Play the lullaby", shows: "tap play", doneWhen: ["Tapping play starts the lullaby"] }],
  });
  check("a stranger's similar project exists", theirs.ok);
  const again = await startCodeProject(sql, user, {
    words: "Build a bedtime dragon story game for my kids, budget $5",
    card: { making: "a bedtime dragon story game", why: "help my kids wind down at bedtime", forWhom: "my kids", outcome: "they fall asleep happy", doneWhen: ["Tapping the dragon starts a story"], stakes: "play" },
    slices: [{ key: "s1", title: "Meet the dragon", shows: "tap the dragon", doneWhen: ["Tapping the dragon starts a story"] }],
  });
  check("started", again.ok);
  if (!again.ok) return;
  const earlier = again.project.found.find((f) => f.source === "Your earlier project");
  check("their own earlier bedtime game is found first", earlier?.title === "a bedtime adventure game", again.project.found);
  check("…with the links its finished steps delivered", (earlier?.links ?? []).includes("https://preview.example/game"), earlier);
  check("…and handed to the agents in the first brief", /Your earlier project: "a bedtime adventure game"/.test((await board.getMission((await ids(again.jobId, "s1")).missionId))?.constraints ?? ""));
  check("another person's project is never searched", !again.project.found.some((f) => /lullaby/i.test(f.title)), again.project.found);

  console.log("10. reading a project is a read — GET moves nothing:");
  const rota = await startCodeProject(sql, user, {
    words: "a chore chart for our flat, budget $5",
    card: { making: "a chore chart", why: "nobody remembers whose turn it is", forWhom: "my flatmates", outcome: "we all see the rota", doneWhen: ["The chart shows this week's turns"], stakes: "play" },
    slices: [
      { key: "s1", title: "Show the rota", shows: "open the chart", doneWhen: ["The chart shows this week's turns"] },
      { key: "s2", title: "Tick a chore off", shows: "tick a box", doneWhen: ["Ticking a box marks it done for the week"], after: ["s1"] },
    ],
  });
  check("started", rota.ok, rota.ok ? undefined : rota.problems);
  if (!rota.ok) return;
  const ro = rota.jobId;
  const ro1 = await ids(ro, "s1");
  const roBoard = (await sql<{ data: { codeMonkey: { projectId: string } } }>`SELECT data FROM buzzy_jobs WHERE id = ${ro}`)[0].data.codeMonkey.projectId;
  const linkOf = async () => (await sql<{ data: { codeMonkey: { slices: { key: string; reviewMissionId?: string }[]; spend?: { usedCents: number } } } }>`SELECT data FROM buzzy_jobs WHERE id = ${ro}`)[0].data.codeMonkey;
  await board.claim(ro1.missionId, ro1.agent);
  await board.deliver(ro1.missionId, ro1.agent, "The rota renders. https://preview.example/rota", ["https://preview.example/rota.png"]);
  const snapBefore = (await board.snapshot(roBoard))!;
  const linkBefore = await linkOf();
  const columns = (snap: { missions: { id: string; column: string }[] }) => JSON.stringify(snap.missions.map((m) => [m.id, m.column]).sort());
  const readOnce = await readCodeProject(sql, user, ro); // exactly what GET /api/buzzy/code?job= answers
  const readTwice = await readCodeProject(sql, user, ro);
  const snapAfter = (await board.snapshot(roBoard))!;
  const linkAfter = await linkOf();
  check("the read shows the delivered step as Checking", readOnce?.slices[0].state === "checking" && readTwice?.slices[0].state === "checking", readOnce?.slices[0]);
  check("a read opens no review mission", !linkAfter.slices.find((x) => x.key === "s1")?.reviewMissionId, linkAfter.slices);
  check("a read creates no mission at all", snapAfter.missions.length === snapBefore.missions.length, { before: snapBefore.missions.length, after: snapAfter.missions.length });
  check("a read moves no mission", columns(snapAfter) === columns(snapBefore));
  check("a read counts no spend", (linkAfter.spend?.usedCents ?? 0) === (linkBefore.spend?.usedCents ?? 0), { before: linkBefore.spend, after: linkAfter.spend });
  check("…so the next step stays parked", (await column((await ids(ro, "s2")).missionId)) === "blocked");
  // The tick is the only door that moves it — POST /api/buzzy/code { action: "tick" }.
  const ticked = await advanceCodeProject(sql, user, ro);
  check("the tick opens the review the read refused to open", Boolean((await ids(ro, "s1")).reviewMissionId));
  check("…and the read then shows the same Checking step", ticked?.slices[0].state === "checking");

  console.log("listing and privacy:");
  const mine = await listCodeProjects(sql, user);
  check("the owner's list has their ten projects", mine.length === 10, mine.length);
  check("a stranger sees only their own", (await listCodeProjects(sql, stranger)).map((p) => p.making).join() === "a bedtime dragon lullaby app");
  check("a stranger can't read one", (await advanceCodeProject(sql, stranger, g)) === null);
  check("reading twice changes nothing more", JSON.stringify(await states(g)) === JSON.stringify(await states(g)));
}

main()
  .then(() => {
    if (failures) {
      console.error(`\n${failures} check(s) failed`);
      process.exit(1);
    }
    console.log("\nall code-monkey flow checks passed");
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
