import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { excludesLibraryWork, isDraftRequest, isDecisionRecallOnly, isFileRequest } from "../src/lib/buzzy/intent.ts";

const source = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
function readGate(text) {
  const normalized = text.replace(/\r\n/g, "\n");
  const off = normalized.indexOf("  const noLibraryWork = ");
  const end = normalized.indexOf("\n\n", off);
  assert.ok(off >= 0 && end > off, "the three draft gate declarations must be present");
  return new Function("message", "hasExistingDraft", "excludesLibraryWork", "isDraftRequest", "isFileRequest",
    normalized.slice(off,end) + "\nreturn requestedDraft;");
}
const unixGate = readGate(source.replace(/\r\n/g, "\n"));
const windowsGate = readGate(source.replace(/\r?\n/g, "\r\n"));
const candidate = (message, existing=false) => {
  const args = [message,existing,excludesLibraryWork,isDraftRequest,isFileRequest];
  const unix = unixGate(...args);
  assert.equal(windowsGate(...args),unix,"Windows and Unix checkout line endings must agree");
  return unix;
};

for (const [message,expected,existing] of [
  ["Remember my dog is Rex. Finalize.",false,false],
  ["Remember my dog is Rex. Write it up.",false,false],
  ["Remember my dog is Rex, go ahead.",false,false],
  ["Remember my dog is Rex and go ahead and draft a card for her.",true,false],
  ["Remember my dog is Rex then go ahead and write a card for her.",true,false],
  ["Remember my dog is Rex. Go ahead and draft a card for her.",true,false],
  ["Remember my dog is Rex. Finalize the invoice.",true,false],
  ["Remember my dog is Rex and finalize the invoice.",true,false],
  ["Remember my dog is Rex. Don't make a file. Finalize.",false,true],
  ["Remember I plan to draft a card for her.",false,false],
  ["Remember that the sign said “Finalize.”",false,false],
  ["Remember my dog is Rex. Finalize.",true,true],
  ["Finalize.",true,true],
  ["Go ahead.",true,false],
  ["Remember what my dog's name is?",false,true]
]) test(message + " (existing=" + existing + ")",()=>assert.equal(candidate(message,existing),expected));

test("recall and explicit file veto still work",()=>{
  assert.equal(isDecisionRecallOnly("Remember what my dog's name is?"),true);
  assert.equal(candidate("Remember my dog is Rex and go ahead and draft a card for her. Don't make a file",true),false);
});

for (const [message, expected] of [
  ["Draft the brief now.", true],
  ["Write a research brief on bus access.", true],
  ["Could you please prepare a one-page design brief?", true],
  ["Write research briefs for the workshop.", true],
  ["What belongs in a research brief?", false],
  ["Make it brief.", false],
  ["Write a brief note.", false],
  ["The example says “Draft the brief now.”", false],
  ["Don't write a brief yet.", false],
  ["Draft the brief now, but don't make a file.", false],
  ["Remember I plan to write a research brief.", false],
]) test("typed brief: " + message, () => assert.equal(candidate(message), expected));
