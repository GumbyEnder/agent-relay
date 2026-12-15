import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { excludesLibraryWork, isDraftRequest, isDecisionRecallOnly, isFileRequest } from "../src/lib/buzzy/intent.ts";

const source = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
const off = source.indexOf("  const noLibraryWork = ");
const end = source.indexOf("\n\n", off);
const gate = new Function("message", "hasExistingDraft", "excludesLibraryWork", "isDraftRequest", "isFileRequest",
  source.slice(off,end) + "\nreturn requestedDraft;");
const candidate = (message, existing=false) => gate(message,existing,excludesLibraryWork,isDraftRequest,isFileRequest);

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
