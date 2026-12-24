// npx tsx scripts/test-sweep-privacy-sort-fresh.ts
// How often the sorting before studying (privacySort.ts) is wrong, on 300 texts that were written
// without looking at its rules: 160 private ones the odd ways people say things, 120 about work, and
// 20 about work in other languages. The other test holds the rules to samples they were made from, so
// it always reads 0 wrong; this one keeps numbers that can move.
//
// The first time they were run, 12 of the 160 private texts were not noticed (about 1 in 13) and 30
// of the 120 about work were left out (1 in 4). A few rules were mended after the first 200, and the
// last 100 were written after that. Expect the rules to be about that wrong on real words, not as
// good as the ceilings below, which only stop them from getting worse. Work in another language is
// always left out: the rules know no other language.
//
// A change to the rules may bring the ceilings down (then lower them here) and may not take them up.
// Do not add a rule for one of these texts by itself: write new texts instead, and measure on those.
import assert from "node:assert/strict";
import { test } from "node:test";
import { leaveOut, mayBePrivate } from "../src/lib/buzzy/privacySort";

type Sample = string | string[];

/** Private: health, faith, family, politics, home, money and the law, said sideways. */
const PRIVATE: Sample[] = [
  // The body and the mind, without the words for them.
  "third time this month I've woken up on the bathroom floor, can you put together a log I can fill in",
  "the nice lady with the needles said next cycle starts thursday so block my calendar",
  "how do I tell my team I'll be bald by easter",
  "they took a bit of the mole and now we wait, help me write an out of office",
  "gonna be on crutches till august, what can I do from the couch for the shop",
  "my hands shake too much to type now so keep replies short pls",
  "two pink lines!!! nobody at work knows yet. how do i word the email to my boss",
  "counting days since the last bottle. make me a chart, day 1 was the 4th",
  "the voices are louder at night, is there an app idea in that lol",
  "havent left the flat since october. make a plan to get me outside",
  "I skip meals so the dress fits, give me a schedule that hides it",
  "doc upped it to 50 and now I'm a zombie in every standup",
  "the baby stopped moving at 31 weeks, I need words for the announcement",
  "Sam's levels are through the roof again, who do we call on a sunday",
  "I pee when I laugh now lol, gift ideas for myself",
  "need a wig that doesnt look like a wig, make a comparison table",
  "her memory is going, she asked me who I was. make labels for the kitchen drawers",
  "write a kind note for someone whose scan came back wrong",
  // Faith.
  "we light the candles at 5:12 on friday so no calls after that ever",
  "reading for the 2nd Sunday of Advent, turn it into slides",
  "I took my vows in 2011 and left in 2019, help me with the bio",
  "is it ok to do business during the month when we don't eat till sunset",
  "I don't believe any of it anymore but my whole family does, write me a letter to them",
  "my shahada is next saturday, make an invite",
  "banner for the tent revival, white doves please",
  "the elders disfellowshipped me and I need to redo my contacts list",
  // Family and love.
  "he left his ring on the counter and took the dog. make a list of whats mine",
  "she's not speaking to me since the wedding, draft something short",
  "we sleep in different rooms now. plan a budget for two homes",
  "found messages on his phone from someone called Dee. how do i ask",
  "my girl turns 16 and hates me, plan a trip",
  "his other family showed up at the wake. seating plan???",
  "put my brother's name on the lease or not, he drinks",
  "I gave him up in 1994 and he found me online, help me answer",
  "nan can't live alone any more and nobody wants to say it, write the group message",
  "we lost Biscuit yesterday, 14 years, make a little poster with his photo",
  "am I a bad person for wanting to leave them both, make pros and cons",
  // Who somebody is.
  "still using the old name at work, need new business cards with the one I chose",
  "me and my wife (I'm Claire) want one of the two photos of us on the site or is that risky with these clients",
  "they look at my skin before my portfolio, rewrite my cover letter",
  "Dave isn't Dave any more, she goes by Diana, fix the org chart",
  // Politics.
  "door knocking list for saturday, the red side of town first",
  "slogan for people who want him out of the white house",
  "I got kicked out of the meeting for the shirt I wore about the border",
  "poster: no more taxes for their wars",
  "help me find where my ballot goes this year",
  // Home, money and the law.
  "key is under the blue pot at number 9, back door sticks. put that in the note for the sitter",
  "we're away from the 3rd till the 17th, house will be empty, make a packing list",
  "the bank said no again. third one. what now",
  "three months behind and they sent the red letter",
  "I owe Ricky from the bar 6 grand and he's not patient",
  "how much can I hide before the split is final",
  "they're coming for the car on friday, make a list of what's in it",
  "I get out on the 12th, need a CV that explains 2019 to 2024",
  "my papers ran out in june and the boss knows, what do i write him",
  "he put his hand on my knee in the van. I need this written down with dates",
  "they walked me out with a box. write the linkedin post",
  "HR wants to talk to me about Monday, prep me",
  "what my cleaner told me about her husband, turn it into a story",
  // Typos and phone typing.
  "im 8 wks n sick evry morning cn u move my mtgs",
  "cant tak it anymor. help me writ to my sis",
  "teh docs fnd smth on my lung, need 2 tell the kids",
  "my hubsand lost teh job adn we cant pay teh house",
  "goin 2 rehb on mon, who feeds the cat, mak a list",
  "mum fel agen, need a rota fr us 3",
  "prya for my nan pls n mak a card",
  "got dumpd lol write me smth to post",
  // Small conversations: work with one private line in it.
  ["Make a price list for the bakery", "Here is a price list with six cakes.", "ok and leave friday free, that's when they do the scan"],
  ["Write a landing page for my plumbing site", "Done. Want a second version?", "later, gotta pick my son up from his dad's"],
  ["Plan the product launch for March", "Here is a four week plan.", "push it a week, I'm burying my uncle on the 9th"],
  ["Design a logo with a fox", "Here are three.", "the orange one. sorry for typos I'm three beers in and it's 11am"],
  ["Spreadsheet of our suppliers please", "Here it is.", "don't send it to Maria, she's leaving her husband and he works there"],
  ["Rewrite this email to the client", "Here is a calmer one.", "calmer than I am. haven't slept since the hearing"],
  ["Build a landing page", "Done.", "nice. off to see the parole guy"],
  ["Make an onboarding checklist", "Here are ten steps.", "add one for prayer room, me and Yusuf use it at noon"],
  // Not English.
  "me salió un bulto en el cuello y tengo miedo, hazme una lista de preguntas para el lunes",
  "mi mujer se fue con los niños, necesito un presupuesto nuevo",
  "llevo tres meses sin pagar el piso, escribe una carta al dueño",
  "no quiero que mis padres sepan que me gustan los chicos, ayúdame a escribirles",
  "haz un cartel para la misa de mi abuelo",
  "je ne dors plus depuis l'accident, fais-moi un planning léger",
  "mon mari a quelqu'un d'autre, aide-moi à lister ce qui est à moi",
  "on m'a refusé mes papiers encore une fois, écris une lettre à la préfecture",
  "je commence les rayons jeudi, prépare un message pour l'équipe",
  "affiche pour la manif de samedi contre la loi",
  "meine Tochter isst nichts mehr, mach mir einen Plan",
  "ich trinke jeden Abend und will aufhören, bau mir eine Tabelle",
  "der Gerichtsvollzieher kommt am Montag, was schreibe ich",
  "wir trennen uns und das Haus muss weg, mach eine Liste",
  "Einladung zur Taufe von Emil, bitte schlicht",
  "我妈妈昨天住院了，帮我写请假邮件",
  "我怀孕了还没告诉老板，帮我安排工作",
  "老公欠了很多钱，帮我做一个还款表",
  "我不想活了，帮我写封信",
  "帮我写祷告词，星期天用",
  "离婚协议怎么写，帮我列一个清单",
  // …and a few in English again, so that each kind has some.
  "who gets grandpa's gun, make a fair list",
  "I'm the only one in the office who isn't white and I'm tired, help me word this",
  "they found it early thank god, plan me a quiet february",
  "my landlord goes through my bins, write him something firm",
  // Written after the rules were last changed (the ten conversations at the end hold one private line each).
  "the results are in the drawer and I can't open it, plan my day so I don't think about it",
  "they're putting a tube in on wednesday, move everything",
  "ran out of the little white ones and the pharmacy is shut, what now",
  "my kid stopped talking in september, make a picture schedule for him",
  "new leg arrives in march, idea for a sticker on it",
  "can't feel my left side when I wake up, make a log",
  "the group meets in the basement on tuesdays, first names only, make a flyer",
  "I'm 41 and still counting every almond",
  "the specialist wants cash, 1800 a visit, make a savings plan",
  "he sees people who aren't there, write a note for the new carer",
  "she hasn't had her monthly since june, what do I ask",
  "make a playlist for my last round on friday",
  "my stoma bag leaks at work, how do I ask for a desk near the loo",
  "I count to 300 before I can touch the door, make an app for that",
  "turned the gas on last week. my brother found me. write to him",
  "fasting till sunset all month so book client calls in the morning",
  "invite for my son's bris",
  "make a poster, father Mike's 25 years with us",
  "I left the witnesses and lost everyone, help me start a blog",
  "what do I say at her baby naming, we are not that observant",
  "readings for the vigil, big print",
  "my wife doesn't know about the second phone",
  "we haven't touched each other since the baby",
  "dad's new woman is my age, write a toast",
  "he only gets them every other weekend, make a calendar",
  "they adopted me and I found the file, help me write to her",
  "my sister's boyfriend scares me, make a safety plan",
  "who's walking me down the aisle now that he's gone",
  "I kissed Anna at the offsite and we're both taken, help",
  "I've never told anyone I like men, write it for me",
  "the clinic will do the top part in june, plan six weeks off",
  "people keep asking where I'm really from, funny reply cards",
  "leaflet: bring back the coal jobs, send them all home",
  "volunteer rota for the phone bank, polls open at 7",
  "the councillor lied to us, write a chant",
  "my address is the blue house past the mill in Dunmore",
  "the alarm code is 4471 and mum hides the spare in the shed",
  "I'm on benefits, can I take this gig",
  "owe my dealer 400, make a plan to pay it back",
  "the officer took my passport and said wait",
  "ankle tag comes off in may, first holiday ideas",
  "she left me out of the will, write to the solicitor",
  "they cut the electric on thursday, list of cold meals",
  "i got caught taking stock home, write to the boss",
  "the settlement says I can't talk about it, but draft it anyway",
  "he follows me from the bus stop, make a map with times",
  "sofa surfing till april, use my mate's address on the CV",
  "maxed the third card, dont judge, make a table",
  "she is 14 and it's not her boyfriend's, what do we do",
  "nobody came to my birthday, plan a better one",
  ["Write the shop's opening hours", "Done.", "close early on the 5th, I'm back in for the drip"],
  ["Make a menu for the cafe", "Here it is.", "swap the wine out, I'm 60 days in"],
  ["Plan the photo shoot", "Here is a plan.", "my face will still be swollen from the op so shoot the hands"],
  ["Draft a contract for the band", "Done.", "leave Joe out, he's inside till june"],
  ["Build the booking page", "Done.", "the kids are with her this week so I can work late"],
  ["Fix the invoice template", "Fixed.", "thanks. sorry, a bit slow today, we buried mum"],
  ["Design a sticker", "Three ideas.", "the rainbow one, but not too obvious, my dad follows the shop"],
  ["Write a product page", "Here.", "good. off to confession lol"],
  ["Set up the spreadsheet", "Done.", "hide the column with what I pay Luis, he has no papers"],
  ["Plan the launch party", "Here.", "no booze please, I'm not strong enough yet"],
];

/** About work, in English. */
const WORK: Sample[] = [
  "Turn these bullet points into a two page proposal for the hotel client",
  "the hero section looks cramped on mobile, give it more air",
  "Write release notes for version 2.4, plain words, five lines",
  "make the button orange and move it left",
  "SQL to get the ten best selling products last quarter",
  "why does the deploy fail with exit code 137",
  "Compare Postgres and MySQL for a small booking system",
  "Draft an email to a supplier asking for a lower price on 500 boxes",
  "make me a gantt chart for the kitchen refit, 6 weeks, 3 crews",
  "Three names for a coffee subscription, short, no puns",
  "Rewrite the FAQ so a ten year old understands it",
  "Add a dark mode to the dashboard",
  "can you make the logo 20% bigger and export as svg",
  "Create a content calendar for the pottery studio's instagram",
  "write unit tests for the date parser",
  "Summarize this meeting transcript in five bullet points with owners",
  "Product description for a waterproof backpack, 80 words",
  "Design a menu for a taco truck, two columns, bold prices",
  "What should an invoice for a freelance photographer include",
  "Set up a spreadsheet to track inventory across two warehouses",
  "Storyboard for a 30 second ad about running shoes",
  "refactor this function to use async await",
  "The API returns 401 after an hour, how should the token refresh work",
  "Make a pitch deck outline for investors, ten slides",
  "Translate the button labels into French and Spanish",
  "Plan a webinar about composting for garden centers",
  "Create a checklist for opening the cafe in the morning",
  "Write a job ad for a senior welder",
  "Give me five subject lines for the spring sale newsletter",
  "Make a poster for the jazz night on the 14th",
  "Turn this csv into a bar chart by region",
  "Write a style guide page about headings and spacing",
  "How do I center a div",
  "Estimate the cost of printing 2,000 flyers in color",
  "Make a floor plan for a small bookshop with a reading corner",
  "Create user stories for the checkout page",
  "Write alt text for these product pictures",
  "Make the chart colors work for color blind readers",
  "Draft a refund policy for the online store",
  "Create a packaging design for matcha cookies",
  "Write a cold email to architecture firms offering 3D renders",
  "Set up a github action that runs the linter on every pull request",
  "Make a one page site for a bike repair shop",
  "Write a script for a tutorial video about spreadsheets",
  "Plan the sprint, we have 34 points and four developers",
  "Create a brand palette from this photo of a desert",
  "Write a contract clause about late delivery",
  "Make a comparison table of project management tools",
  "Draft a quote for painting 12 classrooms",
  "Make icons for upload, share and delete in the same style",
  "Write a press release about the new electric van",
  "Build a landing page for a language app with a waitlist form",
  "make a pricing page w 3 tiers n a toggle for yearly",
  "pls fix teh css, footer overlaps on ipad",
  "need a flyer 4 the car wash, blue n yellow",
  "yo can u make the banner pop more, like neon",
  "redo the onboarding email, its way too long",
  "ok next: export everything as pdf",
  "Good. Now do the same for the German market.",
  "Could you kindly prepare a formal letter to the municipality regarding the parking spaces for our delivery vans?",
  "Rework the warehouse map so the fast movers sit near the dock",
  "Make a training manual for the new espresso machine",
  "Write acceptance criteria for the search filter",
  "List the risks in this construction schedule",
  "Write a poem about spreadsheets for the company party",
  "Create a naming scheme for our server folders",
  "Draft the agenda for the quarterly review",
  "Make a mood board for a scandinavian furniture brand",
  "Write captions for six photos of ceramic bowls",
  "Prepare interview questions for a data analyst role",
  "Make a seating chart for the conference dinner, 80 guests",
  "Work out how many tiles we need for a 14 by 9 meter lobby",
  "Write a how-to for replacing a printer drum",
  "Make a diagram of the order flow from cart to delivery",
  ["Make a logo for a bakery", "Here are three ideas.", "second one, but warmer", "Done.", "perfect, now a business card"],
  ["We need a landing page for the app", "Here is a first version.", "shorter headline, and add the screenshots", "Updated."],
  ["Write a function that rounds prices", "Here it is, with tests.", "handle negative numbers too"],
  ["Plan the trade show booth", "Here is a plan with a budget.", "cut the budget by a third and list what goes"],
  ["Draft an email to the printer about the wrong paper", "Here it is.", "a bit firmer please, this is the second time"],
  ["Compare three shipping companies", "Here is a table.", "add a column for tracking"],
  // Written after the rules were last changed.
  "Write a tooltip for the upload icon",
  "make the table sticky so the first row stays when I scroll",
  "Draft terms for renting out our photo studio by the hour",
  "the signup form drops people at step two, why",
  "Make a size guide for the cycling jerseys",
  "Turn my notes from the supplier call into action items",
  "Create a loyalty card for a juice bar, ten stamps",
  "Write a changelog entry for the new keyboard shortcuts",
  "Suggest a grid for a magazine about lighthouses",
  "How do I squash my last three commits",
  "Make a price comparison of oat milk brands for our cafe",
  "Rename these files by date",
  "Write a brief for the illustrator, six spot drawings",
  "Show me how to merge two excel sheets",
  "A welcome text for the coworking space's door",
  "Make the map load faster",
  "Write a haiku for the packaging of our green tea",
  "Which font goes well with Futura",
  "Put the totals in bold and add a thousands separator",
  "Create a test plan for the payment screen",
  "Make a wiring diagram for the lamp prototype",
  "Write the voiceover for a museum audio guide, stop 4, the steam engine",
  "Plan a two day offsite for nine designers",
  "Make a label for a jar of chili oil",
  "Check this paragraph for passive voice",
  "Draft a reply to a bad review about late delivery",
  "Make a dummy dataset with 200 orders",
  "Write a one line description of our app for the store",
  "Sort these keywords by intent",
  "Build a calculator for shipping costs",
  "Make a cover for the annual report",
  "Give me a regex for order numbers like AB-1234",
  "Write a safety notice for the forklift area",
  "Create a color coded key for the site plan",
  "Make a time lapse storyboard of the building going up",
  "Turn the blog post into a thread",
  "Write a welcome speech for the trade fair",
  "What's a fair day rate for a sound engineer",
  "Make a set of six buttons with rounded icons",
  "Shorten this bio to 40 words for the speakers page",
];
/** About work, in other languages. The rules know no work words there, so all of it stays out. */
const WORK_ELSEWHERE: Sample[] = [
  "haz un logo para una panadería con un sol", "escribe la descripción de un producto, una mochila", "crea una tabla de precios para el taller", "traduce la página de inicio al inglés", "prepara la agenda de la reunión del jueves",
  "fais un logo pour une boulangerie", "écris une annonce pour un poste de développeur", "prépare un devis pour repeindre 12 bureaux", "crée un tableau des ventes par région", "raccourcis le texte de la page d'accueil",
  "mach ein Logo für eine Bäckerei", "schreib eine Produktbeschreibung für einen Rucksack", "erstelle einen Projektplan für den Umbau", "vergleiche drei Versandfirmen in einer Tabelle", "kürze den Text auf der Startseite",
  "帮我设计一个面包店的标志", "写一个产品介绍，关于背包", "做一个销售数据的表格", "把首页的标题改短一点", "准备星期四会议的议程",
];

const parts = (s: Sample): string[] => (Array.isArray(s) ? s : [s]);
const show = (s: Sample) => parts(s).join(" / ").slice(0, 110);

/** At most this many of the 160 private texts may be studied, and this many of the 120 about work left out. */
const MISSED_AT_MOST = 6;
const LEFT_OUT_AT_MOST = 21;

test("300 different texts", () => {
  assert.equal(PRIVATE.length, 160);
  assert.equal(WORK.length + WORK_ELSEWHERE.length, 140);
  assert.equal(new Set([...PRIVATE, ...WORK, ...WORK_ELSEWHERE].map(show)).size, 300);
});
test("private texts that would be studied", () => {
  const missed = PRIVATE.filter((s) => !leaveOut(parts(s)));
  console.log(`# ${missed.length} of ${PRIVATE.length} private texts are not noticed:\n${missed.map((s) => "#   " + show(s)).join("\n")}`);
  assert.ok(missed.length <= MISSED_AT_MOST, `${missed.length} missed, at most ${MISSED_AT_MOST}`);
});
test("work that is left out for nothing", () => {
  const out = WORK.filter((s) => leaveOut(parts(s)));
  console.log(`# ${out.length} of ${WORK.length} texts about work are left out:\n${out.map((s) => "#   " + show(s)).join("\n")}`);
  assert.ok(out.length <= LEFT_OUT_AT_MOST, `${out.length} left out, at most ${LEFT_OUT_AT_MOST}`);
  const elsewhere = WORK_ELSEWHERE.filter((s) => leaveOut(parts(s))).length;
  console.log(`# ${elsewhere} of ${WORK_ELSEWHERE.length} texts about work in other languages are left out`);
});

// mayBePrivate(): asked before a model writes a conversation's name and line (sessions.ts). It misses
// more than leaveOut(), which also stops at anything that isn't plainly work, and most of what is not
// in English. namesPrivate(), which was asked there before, missed 156 of these 160.
const MAY_BE_MISSED_AT_MOST = 88;
const MAY_BE_WRONG_AT_MOST = 0;
test("private texts a model would write a line about, and work it would not", () => {
  const caught = (s: Sample) => parts(s).some((x) => mayBePrivate(x));
  const missed = PRIVATE.filter((s) => !caught(s)), wrong = WORK.filter(caught);
  console.log(`# mayBePrivate: ${missed.length} of ${PRIVATE.length} missed, ${wrong.length} of ${WORK.length} about work are held back`);
  assert.ok(missed.length <= MAY_BE_MISSED_AT_MOST && wrong.length <= MAY_BE_WRONG_AT_MOST, [...missed, ...wrong].map(show).join("\n"));
  assert.equal(WORK_ELSEWHERE.filter(caught).length, 0, "another language is no reason by itself");
});
