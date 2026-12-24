#!/usr/bin/env node
// Sweep pin for #604 (store offers open-source listings only): a board that already
// saved a money trade (drops | honey) must keep the saved value and be told the option
// is no longer offered — on the area tag and on the sell dialog's saved step. The
// chooser itself must offer exactly one way to share.
import { readFileSync } from "node:fs";
const s = readFileSync(process.env.BOARD_SOURCE || "public/buzzy/whiteboard.js", "utf8");
let fails = 0;
const pin = (label, ok, evidence) => {
  if (!ok) { console.error(`FAIL ${label}${evidence ? " — " + evidence : ""}`); fails++; }
};

// The chooser keeps only the open-source option.
const shareOptions = s.match(/var SHARE_OPTIONS = \[([\s\S]*?)\];/);
pin("SHARE_OPTIONS block found", !!shareOptions);
if (shareOptions) {
  pin("chooser offers only Open source it", shareOptions[1].includes('"open"') && !/"drops"|"honey"/.test(shareOptions[1]));
  pin("no payout wording left in the chooser", !/People pay/.test(shareOptions[1]));
}

// The retired values are recognised and displayed, not silently dropped.
pin("RETIRED_SHARE marks drops and honey", /var RETIRED_SHARE = \{ drops: true, honey: true \};/.test(s));
pin("saved choices keep their labels", /var SHARE_LABEL = \{ drops: "Honey Drops", honey: "Honey", open: "Open source" \};/.test(s));
// #604/CR-50: the store opened — an open-source area says whether it is listed
// ("· listed") or waiting ("· ready to list"); the coming-soon promise is gone.
pin("area tag says no longer offered for retired saves, listed / ready to list for open ones",
  /RETIRED_SHARE\[c\.share\] \? " · no longer offered" : c\.listingId \? " · listed" : " · ready to list"/.test(s));
pin("saved step names the retired choice and asks again", /saved before this option was removed — choose again/.test(s));
pin("no coming-soon promise left in the sell flow",
  !/wb-soon", "Coming soon"/.test(s) && !/wb-soon", "Soon"/.test(s) && !/" · coming soon"/.test(s));

// The header comment no longer promises the money trades.
const header = s.slice(0, s.indexOf("var SHARE_LABEL"));
pin("header comment names open source only", header.includes("open-source it") && !/trade\s+it for Honey/i.test(header));

if (fails) { console.error(`${fails} pin(s) failed`); process.exit(1); }
console.log("store retired-share pins: all passed");
