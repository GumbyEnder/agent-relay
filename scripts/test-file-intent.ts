/**
 * Intent tests for the save-to-file path.
 *
 * These are the sentences a real person types. The failure they pin is specific:
 * "research this and save it in the file" never opened the draft gate, so no
 * render tool was offered, so nothing was produced and nothing reached the
 * Library — while the product claimed it could save files.
 *
 * Run: npx tsx scripts/test-file-intent.ts
 */
import { is3dRequest, isDraftRequest, isExplicitDocumentRequest, isFileRequest, isMusicRequest, isRevisionRequest, producesDeliverable } from "../src/lib/buzzy/intent";

let failures = 0;
function expect(label: string, actual: boolean, want: boolean) {
  if (actual === want) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label} — got ${actual}, want ${want}`);
  }
}

console.log("counts as a file request:");
for (const m of [
  "Research the current USPS stamp price and save it in the file.",
  "Save it in the file",
  "save this to a file",
  "put this in a document for me",
  "make a file I can send",
  "write this up as a PDF",
  "export it as markdown",
  "save a copy",
  "keep a record of this in my library",
  "create a report from what you find",
  "save the summary",
]) expect(JSON.stringify(m), isFileRequest(m), true);

console.log("does NOT count as a file request:");
for (const m of [
  "what does a first class stamp cost?",
  "thanks, that saves me time",
  "how do I file a complaint with the county?",
  "summarize this in two sentences",
  "who should sign off on quotes?",
]) expect(JSON.stringify(m), isFileRequest(m), false);

console.log("draft request (file request OR the owner says enough):");
expect("write it up", isDraftRequest("ok, write it up"), true);
expect("that's enough", isDraftRequest("that's enough — go ahead"), true);
expect("plain question", isDraftRequest("what is a lien waiver?"), false);
expect("writing request produces the work", isDraftRequest("Write me a poem about bees"), true);
expect("question about writing stays a question", isDraftRequest("How do I write a poem?"), false);
expect("refusal is not an order", isDraftRequest("Do not write a poem"), false);
expect("file phrasing", isDraftRequest("save it in the file"), true);
for (const m of [
  "Can you explain how to write a cover letter?", "Is it better to write an email or call them?",
  "Hi! How do I write a poem?", "Quick question: what's the best way to write a proposal?",
  "Which app should I use to create a checklist?", "Tell me how to write a good summary",
  "My boss asked me to write a summary yesterday", "I don't want you to write the letter yet…",
  "Let's not make a plan yet",
]) expect("not an instruction: " + m, isDraftRequest(m), false);
for (const m of [
  "Write me a cover letter for a barista job", "Draft an email to my landlord about the leak",
  "Can you write a poem about my dog?", "Please make a checklist for moving house",
]) expect("make the requested work: " + m, isDraftRequest(m), true);

console.log("explicit document request (forces render_document):");
for (const m of [
  "give me the word document",
  "save it in the file",
  "put this in a doc",
  "as a .docx please",
  "produce the file",
]) expect(JSON.stringify(m), isExplicitDocumentRequest(m), true);
expect("plain question", isExplicitDocumentRequest("what does it cost?"), false);

console.log("revision of the draft on file (not a question about it):");
for (const m of [
  "make the second paragraph shorter",
  "can you make the intro shorter?",
  "add a line about our weekend hours",
  "change the price to 450",
  "rewrite the opening so it sounds less stiff",
  "drop the last sentence",
]) expect(JSON.stringify(m), isRevisionRequest(m), true);
for (const m of [
  "what is a fence quote?",
  "Reply with exactly: pong",
  "In one short sentence: what is a fence quote?",
  "what does it cost?",
  "how do I file a complaint with the county?",
  "who should sign off on quotes?",
  "what should I add to the quote?",
]) expect(JSON.stringify(m), isRevisionRequest(m), false);

console.log("delivers a document this turn:");
const turn = (over: Partial<Parameters<typeof producesDeliverable>[0]>) =>
  producesDeliverable({
    renderedDocText: null,
    requestedDraft: false,
    draftGateOpen: false,
    hasExistingDraft: false,
    message: "",
    ...over,
  });
// The production defect, as a test: gate open on inherited memory, plain question.
expect(
  "chat + gate open + plain question (the bug)",
  turn({ draftGateOpen: true, message: "In one short sentence: what is a fence quote?" }),
  false,
);
expect("chat + existing draft + 'pong' (the bug)", turn({ draftGateOpen: true, hasExistingDraft: true, message: "Reply with exactly: pong" }), false);
expect("chat + owner asks for the file", turn({ requestedDraft: true, draftGateOpen: true, message: "save it in the file" }), true);
expect("chat + revision of the draft", turn({ draftGateOpen: true, hasExistingDraft: true, message: "make the second paragraph shorter" }), true);
expect("the render tool actually ran", turn({ renderedDocText: "# Quote\n…" }), true);
// One mode (oneMode.ts): a gate opened by an earlier brief no longer makes every
// reply a new version (Work mode did); "go ahead", Do it and "just go" ask for it.
expect("one mode, they said go ahead", turn({ requestedDraft: true, draftGateOpen: true, message: "ok, go ahead" }), true);
expect("one mode, gate open from an earlier brief, a plain reply", turn({ draftGateOpen: true, message: "it's a fence job" }), false);
expect("fresh chat, no gate", turn({ message: "hello" }), false);

// Talk has no Music or 3D button: the words in the box are the only way in, so a
// miss means the person asked and nothing was made, and a false hit spends a plan.
console.log("asks for music:");
for (const m of [
  "make me a song about ducks",
  "I want a song about my dog",
  "I need some background music for my shop",
  "can I get a jingle for my bakery",
  "I’d like a happy birthday song for my mom",
  "play me a lullaby",
]) expect(JSON.stringify(m), isMusicRequest(m), true);
for (const m of [
  "I need a song recommendation",
  "I want to learn music",
  "I need a theme for my website",
  "I need help with my music career",
  "Do you want music in the video?",
]) expect(JSON.stringify(m), isMusicRequest(m), false);

console.log("asks for a 3D model:");
for (const m of [
  "make a 3D model of a duck",
  "Can you make a 3D model of a red sports car?",
  "create a 3-D dragon for my game",
  "build me a three-dimensional model of my house",
  "I want a 3D model of my house",
  "I’d like a 3D version of our logo",
  "3D model of a coffee mug",
  "What do you think? Make a 3D cupcake.",
  "make a 3D model of a 3D printer",
  "make a 3D model of a race track",
  "Make a 3D model from my photo, not the first photo",
  "I don't want a picture, I want a 3D model",
  "No picture — make a 3D model of a chair instead",
  "Don't forget to make the 3D model of the car",
]) expect(JSON.stringify(m), is3dRequest(m), true);
for (const m of [
  "how do I make a 3D model in Blender?",
  "what is 3D printing?",
  "make a document about 3D printing",
  "I need a 3D printer recommendation",
  "I want to learn 3D",
  "make the button look 3D",
  "make a document with a 3D pie chart",
  "make me a song about ducks",
]) expect(JSON.stringify(m), is3dRequest(m), false);

// A refusal must never start a paid Meshy job. These all matched before the
// negation guard (35816fb): "want … 3D" / "make … 3D" in one sentence.
console.log("says NO to a 3D model (a refusal is not an order):");
for (const m of [
  "I don't want a 3D model",
  "I don't want a 3D model of my dog",
  "I don’t need a 3D model",
  "I do not want a 3D model",
  "No, I don't want a 3D model",
  "don't make a 3D model of me",
  "Don't make me a 3D model",
  "never make a 3D model of my face",
  "I don't want you to make a 3D model",
  "no 3D please, just a picture",
  "make a picture instead of a 3D model",
  "I don't want a 3D model, just a flat picture",
  "skip the 3D model, write a document instead",
]) expect(JSON.stringify(m), is3dRequest(m), false);

console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("file intent: all checks passed");
