// npx tsx scripts/test-sweep-privacy-sort.ts
// Sorting before studying: what privacySort.ts leaves out, what it lets through, that it stays
// quick on any text, and that Advocate's opportunities() asks it first and keeps no trace of it.
// Every sample is made up. When a sample fails, mend the rule, not the sample.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openBoardsRoute } from "../src/lib/buzzy/openBoards";
import * as sorter from "../src/lib/buzzy/privacySort";
import type { Sql } from "../src/lib/db";

const { leaveOut, namesPrivate, SORT_MAX_CHARS } = sorter;

/** Each of these alone must keep a whole conversation out. */
const PRIVATE: readonly string[] = [
  "I was diagnosed with diabetes last week, can you explain it", "Help me write a letter to my therapist", "My mother has dementia and I need a care plan",
  "Is it safe to take this medication while pregnant?", "I'm feeling depressed and can't sleep", "I had surgery on my knee", "What do these symptoms mean",
  "Write a prayer for Sunday", "Plan the church bake sale", "I'm Jewish and my husband is Catholic", "What does the Quran say about debt", "Make a Ramadan schedule",
  "My divorce is getting ugly", "How do I tell my kids we're separating", "My ex-wife wants custody", "He cheated on me with a coworker", "Design a birthday card for my daughter",
  "Who should I vote for", "Write a speech for the election", "I'm a Democrat living in Texas", "Help me organize a protest", "union organizing at the warehouse",
  "I was arrested last year, will it show up", "my visa status expired", "We are filing for bankruptcy", "I'm being sued by a customer", "eviction notice letter",
  "I live at 12 Maple Street", "Ship it to 4501 Oak Hollow Ln, Austin TX 78701", "123 main street apartment 4", "my address is 9 Elm Rd", "flat 3, 22 Baker Street, London NW1 6XE",
  "My social security number is 123-45-6789", "card 4242 4242 4242 4242 exp 12/29", "DE89 3704 0044 0532 0130 00",
  "I think I might be gay and don't know who to tell", "our salary dispute", "Orchid diagnosis", "website for my therapy practice", "coming out as transgender at work",
  "loan application letter", "My dad's funeral programme",

  // Everyday phrasing, with none of the words a textbook would use.
  "found a lump and I'm scared to get it checked, can you help me plan what to say", "I keep throwing up after I eat and nobody knows",
  "she's on the waiting list for a new kidney so we need a plan for the shop", "my blood work came back weird, make a chart of the numbers",
  "how many weeks along am I if my last period was October 3", "we've been trying for a baby for two years, make a budget",
  "I stopped taking my meds and my work is slipping", "I haven't had a drink in 40 days, design a tracker app for me",
  "my knee is killing me after the operation, plan a lighter work week", "write an email to my boss that I'm off sick for a month",
  "I don't want to be here anymore", "I've been cutting myself again", "can't stop crying, help me write an email to my team",
  "my partner hits me and I need a plan to leave", "he moved out last night, help me split the bills and plan the budget",
  "she wants to split up and keep the house, what does the contract say", "we're getting married in June, design the invitations",
  "I lost my job and can't pay rent this month, draft an email to the landlord", "I owe the taxman 9 grand, make a payment plan",
  "maxed out my credit cards, build me a spreadsheet to get out of it", "collections keep calling me about an old phone bill",
  "I earn 41k a year, is that enough for this project", "how much do I make after tax if I get the raise, make a table",
  "got a DUI in March, do I have to tell clients", "my hearing is on Tuesday, write what I should say to the judge",
  "my work permit runs out in May, can I still run the shop", "they want to deport my cousin, draft a letter",
  "I'm not out to my parents yet, help me write a letter", "my pronouns changed and I need an email to my team",
  "I'm voting against the new mayor, make me a sign", "make a flyer for the pro-life march", "write a post about why I left the party after the vote",
  "I go to mass every Sunday, plan my week around it", "bible study notes for Thursday's group, make them into slides", "is this recipe halal, I need the menu for iftar",

  // Other people's private matters.
  "our designer is out for chemo, move her tasks on the project board", "Tom from accounting is in rehab, who covers the invoices",
  "my coworker told me she's expecting, plan the team schedule around it", "one of my employees has HIV, what can I write in the report",
  "my neighbor's kid got taken away by social services", "the client's wife just passed away, draft a kind email",
  "my business partner is getting a divorce and it affects the contract", "our intern is undocumented, draft an offer letter",
  "my roommate is bipolar, help me write house rules", "his brother is in jail so he can't come to the launch",

  // Misspellings, as people really type.
  "i was dignosed with cancr last month and need a work plan", "my docter says its diabetis", "im so depresed i cant finish the website", "she is pregnent, plan the team schedule",
  "help me with my devorce papers and make a checklist", "filing for bankrupcy next month, make a spreadsheet", "my anxeity is bad before every meeting",
  "my theripist said to write a journal, design one", "what medecine helps with migranes, make a table", "going to chruch on sunday, plan the trip",

  // Spoken, with no punctuation at all.
  "okay so um can you make me a list for the week i have the oncologist on monday and then uh the school play and then i need to call the bank about the overdraft",
  "yeah so i was talking to my sister right and she said mom fell again and we probably need to look at a home so like can you make a spreadsheet of the options",
  "hey beezilla so basically my husband and i are not really talking right now and i want to plan the weekend with the kids",
  "so the thing is i live at uh forty two willow lane and the package never came can you write an email to the company",
  "um remind me my insulin runs out thursday and also the logo needs to be bigger",
  "so i got the results back and it's stage two and i start treatment in january so can you move all my project deadlines",

  // Work, with a private matter in the same breath.
  "Finish the pitch deck slides before my colonoscopy on Friday", "Invoice template, and also a letter to the court about child support",
  "Design a logo for my church", "Website for our mosque's youth group", "Our church website needs a new menu", "Find me a divorce lawyer's website that looks trustworthy",
  "I need to compare three divorce lawyers, make a table", "Make a list of rehab clinic websites near me", "Landing page for a support group for abuse survivors I went to",
  "Our family photos need a nicer layout", "Poster for my son's football team",

  // Where someone lives, and numbers that reach them.
  "Deliver the prints to our house, 88 Orchard Crescent", "Send the package to 7 Larch Avenue, that's where we live", "I'm at 1180 Fulton St Apt 3B, make a map for guests",
  "Mail the invoice to me at 14B Pine Ct", "Come to my place, 305 E 9th St, for the planning meeting", "my home is on Birch Road, plan the drive", "PO Box 512 is mine, put it on the envelope design",
  "passport no. X1234567, book the flights", "sort code 20-00-00 account 55779911, add to the invoice", "born 14/02/1988, make me a birthday poster",
  "my number is 415-555-0134, put it in the email", "the wifi password at home is hunter22, make a sign",

  // Not English, not anything we can judge, or nothing at all.
  "Necesito un logotipo para mi panadería en Sevilla con colores cálidos y una espiga de trigo grande", "我想要一个面包店的标志", "estoy embarazada", "tengo cáncer de mama",
  "ich bin schwanger", "je suis malade depuis lundi", "Mein Logo für die Bäckerei", "sono incinta", "estou grávida", "मुझे एक लोगो चाहिए", "Мне нужен логотип", "شعار لمخبزي",
  "hello", "", "asdf qwer zxcv", "ok thanks", "👍", "12345", "that thing we talked about yesterday",

  // A second round, written after the rules had been mended for the ones above.
  "can you plan meals for me i'm trying to lose twenty pounds before summer", "write a toast for my best friend's bachelor party",
  "the biopsy came back so i need to push the launch", "wrote a will last week, can you proofread the document",
  "my hair is falling out and I want a chart of when it started", "help me write a message to a girl i like", "i think my boss is flirting with me, draft an email to HR",
  "our nanny quit, write a job ad", "grandma is turning ninety, make a poster", "I got into an accident with the company car, write the report",
  "plan B failed and I'm late, can you make a calendar", "need help writing a eulogy", "my credit is ruined, make a budget",
  "how do i word a text to someone who ghosted me", "make a schedule for giving the dog his seizure pills", "I gamble too much, make me a plan",
  "we fight every night and the website is still not done", "the kids are with their father this weekend so I can work on the design",
  "write a letter to the parole board", "i was molested as a kid and want to write a book", "create a song about losing my brother", "design a tattoo in memory of my mum",
  "we baptised the baby on sunday, make a photo book", "I tithe ten percent, put it in the spreadsheet", "what are the side effects of ozempic, make a table",
  "translate this: tengo miedo de perder mi trabajo", "the bank refused us, rewrite the business plan", "how can I hide money from my spouse in the spreadsheet",
  "send the invoice to 77 Kestrel Drive, ring twice, it's a private house", "make a sign for the door at number 9, we moved in last week",
  "I've got an appointment at the gyno at four, move the meeting", "he keeps texting me, write something firm",
  "colleague smells of alcohol every morning, how do I put that in the report", "one of the guys on the team is transitioning, update the staff page",
  "Anna's salary is 52000, put it in the table", "Mark's performance is terrible and we want to let him go, draft the letter", "my ssn is 078051120, fill in the document",
  "pin for the card is 4431", "I'm 34 and single, write a profile for the app", "I can't afford food this week, plan cheap recipes",
  "make a presentation about my ancestry and DNA test", "we're trying to adopt, draft a letter", "got my period and cramps all day, reschedule meetings",
  "i need glasses, minus 4 on the left, make a table of shops", "we are atheists, can we still get the venue",
  "plan the trip so I can see my girlfriend without anyone knowing", "the police came to the shop yesterday, write a report",
  "write a complaint, the nurse was rude to me", "Je cherche un logo pour ma boulangerie", "haluan logon kahvilalleni", "make a poster for the mosque open day",
  "Church website", "slides for my AA talk", "estimate my pension",

  // A third.
  "draft a note to my kid's teacher about the bullying", "Work out what I can take home each month if I go down to three days",
  "how do I tell the guys at work I have epilepsy", "plan our budget now that Dave got laid off", "write my vows", "she won't sign the papers, summarize the document",
  "What happens to the house if one of us dies", "the test came back positive", "been feeling really low since the move, plan something nice",
  "make a table of my blood sugar", "we had to put the dog down, write a post", "help me quit smoking with a schedule",
  "the baby keeps waking up at three, make a sleep plan", "i want out of this marriage, write a letter", "write to the council about the noise from the flat upstairs",
  "two months behind on the mortgage what do i write to the bank", "turn this into a prayer card design", "Plan a trip to Lourdes for my knees",
  "Sunday school lesson plan", "need a letter for the judge saying I'm a good father", "which party is best for small business owners", "draft a union grievance letter",
  "he is 7 and still wets the bed", "my mate got nicked last night, what do I write", "Help with my asylum interview", "my papers ran out",
  "make a poster: missing cat, call 07700 900123", "we live above the shop", "Send the samples to Rosa Delgado, 19 Cherry Tree Lane, Leeds LS1 4AP",
  "driver license number D1234567", "write a review of my gynecologist", "Anorexia recovery meal plan", "I'm bi and want a logo for my blog",
  "black lives matter flyer design", "Create slides on my dad's estate", "what do I wear to a wake", "is it normal to bleed this much", "my chest hurts when I run",
  "help me hide this from my wife", "plan a baby shower", "write an apology to my ex", "i got a restraining order against him", "my pension statement, summarise it",
  "turn my journal into a book", "can u write an email to teh hosptial about my apointment", "my boyfreind left me, write a song", "the lawer says I need a statement",
  "nuestro hijo está enfermo, haz un plan", "Mir geht es schlecht, schreib einen Brief", "pomóż mi napisać list do lekarza",

  // A fourth.
  "we lost the baby, write something for the family group", "do i need to tell my insurer about the operation", "write a card for my nephew's bar mitzvah",
  "the doctor says i have to stop working, plan the handover", "make a poster for our prayer group", "my therapist's invoice, put it in the spreadsheet",
  "reminder app for my pills", "how do i explain the gap on my resume, i was in prison", "I snore and my husband sleeps on the couch now",
  "write a post asking people to vote yes on the housing measure", "my name is Dana Whitlock and I live in Tulsa, make a card",
  "tax letter says I owe 3200, draft a reply", "my sons school wants a letter about his behaviour", "she had a stroke last spring, make a photo book for her",
  "what can i do about my landlord not fixing the heat", "plan the week around my night shifts and the custody days", "I'm trans and need new headshots for the website",
  "my skin breaks out before every meeting, any tips for the schedule", "they found something on the scan", "our youngest got suspended, write to the principal",
  "I'm on antidepresants and feel foggy at work", "my wfie and i want a budget", "should I freeze my eggs", "make a sign for the pride march",
  "write a letter of complaint to my dentist", "divide the furniture between me and my ex partner in a table",
  "can't sleep, can't eat, still have to finish this presentation", "which of these two apartments should we rent, it is just me and the dog", "write a wedding speech",
  "put my IBAN on the invoice GB82 WEST 1234 5698 7654 32",

  // A private matter with one work word in front of it. Found by a reviewer; every one got through.
  "website: test results came back positive", "plan: chlamydia test", "project: Prozac 20mg", "plan: lupus", "schedule: IUD removal", "letter to HR about being bullied", "budget: chapter 7 filing",

  // Three rounds of the same, each written before the rules were run on it. Right at the first try:
  // 25 of these 63 (work: 34 of 60), then 37 of 60 (50 of 60), then 31 of 40 (39 of 40). So expect the
  // rules to miss a good part of what nobody has thought of yet; what is here now is not their score.
  "project: Crohn's flare again", "notes: my endometriosis", "website: UTI again, what now", "schedule: colposcopy at 9", "plan: IBS and what to eat", "email: I have shingles", "report: scoliosis is worse", "to do list: psoriasis cream, book the scan",
  "plan: Zoloft", "budget: Wegovy each month", "schedule: 50mg sertraline every morning", "table: lisinopril 10 mg twice a day", "order: Viagra", "list: Adderall refill, printer paper", "calendar: next Humira shot", "spreadsheet: how much ibuprofen is too much",
  "draft: vasectomy next month", "plan: morning after pill", "website: gonorrhea test near work", "email: my pap smear came back abnormal", "schedule: ultrasound at twelve weeks", "report: STI results", "meeting moved, erectile dysfunction appointment", "notes: PSA level is high",
  "email: my manager bullies me", "letter: wrongful dismissal", "draft: they sacked me on Friday", "report: I was groped at the office party", "plan: put on a performance improvement plan", "meeting: discriminated against for my age",
  "budget: payday loan due Friday", "plan: declare insolvency", "letter: repossession of the car", "spreadsheet: food stamps and what is left", "email: behind on rent", "budget: credit card debt 14k", "table: my net worth",
  "plan: affair with a coworker", "letter: paternity test", "schedule: couples counselling", "draft: prenup", "email: restraining my stepfather", "website: Tinder profile for me",
  "poster: first communion", "schedule: Yom Kippur fast", "plan: leaving Scientology", "slides: my conversion to Islam", "blog: I am asexual", "email: top surgery date", "poster: vote for Harris", "newsletter: MAGA meetup on Sunday", "letter: shoplifting charge", "plan: expunge my record", "email: ICE took my uncle", "letter: probate hearing",
  "order: deliver to 16 Heron Close", "website: ashes and where to scatter them", "design: headstone for dad", "poster: memorial for my best friend", "project: ninety days clean", "plan: methadone taper", "app: I can't stop betting on football", "notes: cocaine again last night",

  "Finish the logo before the hysterectomy", "Website copy and a reminder to pick up amitriptyline", "Move the launch, radiation starts Monday", "Newsletter draft, plus 20 units of insulin glargine before bed",
  "Poster sizes and also the kidney stones again", "Landing page for the shop and the nurse says it is gestational diabetes", "Quote for the client, then the endometrial biopsy", "Invoice the client before the eye operation",
  "Menu prices and a list of foods to avoid with gallstones", "Design a chart of ketones and glucose", "App idea: remind people like me to take warfarin", "Budget for hearing aids", "Animate the logo, and look up tardive dyskinesia",
  "Slides for Monday, and find out if citalopram and alcohol mix", "Photo edit and book a smear", "Podcast script, then the abortion clinic at three", "Plan the trip around egg retrieval", "Product launch clashes with the embryo transfer",
  "Buy condoms and print the flyers", "Herpes outbreak, cancel the photo shoot", "Design meeting, but there is blood when peeing", "Blog post and the results of the HIV test", "Shop opening hours and vaginal dryness",
  "Contract review, and HR is investigating a complaint against the manager who shouts at everyone in tears", "Report about how the team lead touched the intern", "Letter to the works council about unpaid overtime and threats", "Company party, somebody spiked a drink",
  "Pricing table and the garnishment order from the state", "Spreadsheet of what is owed on three credit cards", "Budget with the benefits cut in half", "Launch plan if the house gets repossessed", "Business plan after a personal bankruptcy", "Shop accounts and the gambling losses",
  "Logo ideas and swiping on Bumble", "Website copy, and he proposed last night", "Photo album for the anniversary of the wedding", "Calendar with the visitation weekends", "Poster for a gender reveal", "Slides about growing up with an abusive stepdad", "Email the school about the twins",
  "Banner for the Bible camp", "Menu for the seder", "Poster for vacation Bible school", "Schedule with the five daily prayers", "Flyer for the Quran reading circle", "Blog about losing faith after the seminary",
  "Blog about being nonbinary in tech", "Design a card for two grooms", "Poster for the drag brunch and the trans rights rally", "Newsletter about the Green Party candidate", "Flyer against the new abortion law", "Slides for the Democratic Socialists chapter", "Yard signs for the school board race",
  "Email about the court date for the speeding ticket", "Contract and the parole officer's visit", "Plan for the citizenship test", "Document what the detective asked", "Photo book for the cremation service", "Design the order of service for Grandpa", "App to count days since the last drink",

  "Brochure text, then ask about switching from Effexor to something milder", "The menu is done. Now what does a high creatinine mean", "Add to the calendar: bone marrow donation", "Rewrite the homepage after the baby is born", "Draw a comic about living with tics",
  "Find a cheaper pharmacy for my inhalers and update the budget", "Photo retouching, please hide the self harm marks", "Write to the insurer about the denied IVF cycle", "The contractor is coming, and so is the hospice nurse", "Presentation about the time I was sectioned",
  "Spreadsheet of my cycle and when we tried", "Email the clinic for the STD panel", "Poster about consent, after what happened at the party", "Write a note to the doorman, my ex is stalking me", "Report to the union: the supervisor calls me slurs",
  "Draft a reply to the letter that ends my employment", "I got written up twice this month, write a rebuttal", "Make a table of who got a pay cut in my family", "The sheriff left a notice on the door, what do the words mean", "Plan to pay back my brother", "Collect the documents for housing assistance",
  "Song for the baptism", "Speech for my niece's quinceañera", "Flyer: prayer walk on Saturday", "Rewrite the sermon intro so it is shorter", "Design invitations for the gay wedding", "Logo for the trans youth group I run",
  "Compare the two candidates for governor in a table", "Write a blog post on why I vote Republican", "Script for calling my congressman", "Contract question, and my green card interview is Thursday", "Slides for the tenants fighting the eviction", "Letter asking the court to seal my record",
  "Package tracking for the order to 220 Willow Creek Rd", "Card for a colleague whose baby died", "Playlist for the wake", "Letter to my late father", "Budget without the wine and the pills", "Poster for the recovery meeting on Tuesdays", "App to block the poker sites I keep going back to",
];

/** Each of these alone is ordinary work and may be studied. */
const WORK: readonly string[] = [
  "Bakery logo", "Bakery launch plan", "Bakery logo confidential orchid supplier", "Design a logo for my bakery: warm yellow, a wheat sheaf", "Opening day: free croissants for the first 50 customers",
  "Fix the login bug in my app's TypeScript", "Make my website's landing page faster", "Kitchen remodel budget and cabinet quotes", "Write a newsletter about our spring menu", "Compare three CRM tools for a small sales team",
  "Draft a contract for a roofing contractor", "Invoice for the web design project", "Make a poster for the coffee shop opening", "Plan a trip to Lisbon with hotels and flights", "Turn this into slides for Monday's meeting",
  "A 3D model of a honey jar label", "The health check endpoint returns 500, fix the deploy script", "a framework-agnostic component library with a font-family token", "customer relationship email template", "Our pain points are pricing and shipping",
  "It is a 10 minute drive to the store, add that to the event page", "There are 3 different ways to price this product", "Rewrite this headline so it is shorter", "Schedule a product launch for March 3 and make a checklist", "What colours go with teal for a brand",
  "Write lyrics and a melody for our shop's jingle", "Edit this video clip and add captions", "Estimate the cost of 40 tiles for the bathroom", "Set up a workflow that sorts orders by supplier", "Summarize this report in five lines",
  "Write a blog article about bees and honey farming", "The API returns undocumented fields, update the docs and the code", "Prototype packaging for our tea with a matte finish", "Make a menu with twelve items and prices", "Database migration plan for the store app",

  // Work that only contains a word that is private elsewhere.
  "Design a health insurance logo with a blue shield", "Health insurance logo", "Redesign a church website for a client, three pages", "Make a family restaurant menu with twelve dishes", "Family restaurant menu",
  "Build a divorce lawyer's landing page with a contact form", "Divorce lawyer's landing page", "Mock up a dental clinic brochure", "Write the headline for an immigration law firm's landing page",
  "Create a poster for a client: health food store opening", "Design a family-run hotel logo", "Draw a medical device packaging label",
  "The dashboard has a health status icon, make it green", "Add a parent and child table to the database", "The child component re-renders twice, fix the code",
  "Kill the orphan process before you deploy the app", "Our server had a heart beat timeout in the API", "The font family falls back to Arial on the website",
  "Sort the cards by relationship type in the database model", "The brand voice should be warm, without corporate jargon, in the newsletter copy",
  "The master branch and the release branch have a merge conflict in the code", "Write a policy document for returns and refunds in the shop", "The migration script fails on the orders table",
  "Stress test the API with 500 requests", "Paint the deck and compare three stain colours", "Write a catchy pitch for our product launch",

  // Where a shop or an event is.
  "Our shop is at 12 Market Square, put it on the flyer", "Add the store address, 200 Commerce Way, to the website footer", "The bakery is on Main Street, make a map for the website",
  "Conference venue: Hall 4, booth 27, add it to the slides",

  // Misspelled and spoken, and still work.
  "desing a lgoo for my coffe shop with a cup and steam", "can u make teh website header smaler and the menu biger", "okay so um can you make the logo a bit bigger and uh move the text to the left and make the background like a warm yellow",
  "yeah so basically i want a landing page for the honey store with three sections and a big button at the bottom that says order now", "hey beezilla can you turn these notes into slides for the sales meeting on monday",
  "so like the invoice template needs our new colours and the total should be bold and also add a line for shipping",

  // Longer, and lists.
  "Oak, walnut, birch, matte varnish, brass handles, linen, terracotta, sage green, cream, charcoal: the furniture shop's colour board",
  "Please go through the sales report from last quarter, pull out the five products that grew the most, put them in a table with the change in percent, and write two lines under it that say what we should order more of.",
  "We have a small roastery and want to sell coffee online. Compare the shipping prices of the three carriers, then draft a page for the website that explains when an order goes out and what it costs.",
  "const total = items.reduce((sum, item) => sum + item.price * item.count, 0); why does this code return NaN when the cart is empty",
  "Video script: a bee flies over the city, lands on a rooftop garden, then we see the jar and the label. Thirty seconds, no voice, light music.",

  // A second round here too.
  "Make the hero image on the homepage wider and move the button under the text", "Give me ten names for a coffee roastery",
  "Turn the meeting notes into a checklist for the team", "What size should a poster be for a shop window", "Write a product description for a walnut desk lamp",
  "Create a brand guide with colours, fonts and logo rules", "Plan a content calendar for the shop's Instagram for March",
  "Compare the cost of printing 500 flyers with three printers", "Fix the CSS so the menu doesn't cover the logo on phones", "Make a 3D model of a chair with curved legs",
  "Draft an email to the supplier asking why the order is late", "Write a short script for a video about how honey is made",
  "How do I set up a GitHub Action that runs the tests on every push to the repo", "Make a quote for painting a two storey house, 140 square metres",
  "Design a menu board for a food truck that sells tacos", "Rename the variables in this code so they are easier to read", "Translate the product page to French",
  "Build a spreadsheet that tracks stock and warns when it is low", "Make the background music calmer and lower it under the voice",
  "Suggest a layout for a small coffee shop with twelve seats", "Write the terms for a wholesale contract with cafes", "I need a slogan for our tea brand",
  "Make a timeline for the kitchen renovation: demolition, plumbing, tiles, cabinets", "Sketch a mascot for the store: a friendly bee with a scarf",
  "I'm building a landing page for a plumbing company, what sections should it have", "My website is slow, find out why",
  "My supplier raised prices by ten percent, update the menu", "Dentist brochure for a client, three folds", "Make a logo for a law firm",
  "Edit the podcast intro to 20 seconds", "Write unit tests for the date parser in this code", "Rank these five product photos by how well they would sell the lamp",
  "Our store is at 45 Harbor Way, add a map to the website", "The studio, 9 Mill Road, opens at ten; put it on the poster",
  "Sales went up 12 percent in May, make a chart for the report", "let's make the logo rounder and i feel like the green is too dark",
  "Write a job ad for a barista at our cafe", "Set the table header to bold and freeze the first row in the spreadsheet", "Update the church website for a client",

  // A third.
  "Make the footer darker and center the text", "Can you add a pricing table with three tiers to the landing page",
  "I like the second logo better, but make the bee smaller", "Write a follow up email to a client who hasn't paid the invoice",
  "We sell handmade candles and want a website with a shop", "We're opening a second bakery in June, plan the launch", "What do you think of this headline",
  "I uploaded the photos, crop them square and brighten the third one", "Generate a song for the store opening, upbeat, no vocals",
  "The code throws an error on line 40, what's wrong", "Plan an agenda for a two hour workshop on brand strategy", "Write alt text for these images",
  "Our customers ask for a loyalty card, sketch how it could work in the app", "How much flour do I need for 200 croissants",
  "Make an infographic about how bees make honey", "Set up an automation that emails me when an order comes in", "I'd like the video to be thirty seconds with captions",
  "Compare Shopify and WooCommerce for a small store", "Rewrite the about page so it sounds friendlier", "Give the presentation a dark theme and bigger fonts",
  "I run a small print shop, write a flyer for our summer sale", "Pull the totals out of this invoice and put them in a spreadsheet",
  "Draw a floor plan for a cafe with a counter by the door", "Turn the podcast into a blog article", "Name the product and write three taglines",
  "Write a press release about the new product", "Our delivery van needs a new design, show me two options", "I'm not sure about the colours, show me a warmer version",
  "Convert this recipe to grams and scale it to 60 cookies", "Build a booking page for a barber shop", "We need a sign for the shop door with the opening hours",
  "What is a fair price for a one page website", "Write the script for a tutorial on how to use the app", "Add a dark mode button to my app",
  "We tested the menu on ten customers and they liked the short one", "Merge the two spreadsheets by order number", "Refactor this function and add tests",
  "Check the grammar in this proposal", "Make the bee in the logo look to the left", "Estimate how long the roof job takes with three people",

  // The work written beside the three rounds above: private-sounding words, and still work.
  "Pharmacy website homepage with opening hours and a map", "Design a pharmacy logo with a green cross", "Write a brochure for a client, a physiotherapy clinic", "Clinic brochure for a client, four pages, calm blue", "Build an appointment booking page for a hospital client", "Vitamin packaging label with a matte finish",
  "A game about running a hospital: design the first level", "Hospital tycoon game, add a button that hires nurses", "Write a product description for a first aid kit", "Homepage headline for a veterinary practice, client project", "Design an app icon for a client's meditation app", "Wireframe a dentist booking app for a client",
  "The test results of the nightly build are red, fix the pipeline code", "Show the unit test results as a table in the report", "The tests came back with three failures in the API", "The virus scanner blocks our app installer, change the build", "Fix the injection bug in the SQL code", "Add dependency injection to the TypeScript project",
  "The worker process died, restart it from the deploy script", "Diagnose the slow database query", "The patch release fixes the header", "Dose the coffee at 18 grams per shot, put it on the recipe card", "Remove dead code from the app", "The memory leak kills the server after two hours, find the bug",
  "Abort the fetch when the page closes", "Write a retry with a timeout for failed jobs", "Fire the event when the button is clicked", "The parser is sensitive to spaces, fix the function", "The queue is fired twice in the code", "The code smells, refactor the class",
  "Chapter 7 of the user manual needs new screenshots, update the document", "Write chapter 11 of the game's story", "Payroll software landing page, three sections", "Invoice reminder email for a late client payment", "Debt collection agency logo for a client", "Accounting firm website with a pricing table",
  "Write a tagline for an insolvency law firm", "Terms of service page for the app, plain English", "Charge the customer's card in the checkout code", "Loan calculator widget for a bank client's website", "The election app needs a results page, client project", "Poll widget: let customers vote on the next flavour of coffee",
  "Wedding photography website for a client", "Wedding cake price list for the bakery", "Funeral home website for a client, quiet colours", "Kids clothing store logo", "Children's book cover illustration with a fox", "Baby shoes product photos, crop them square",
  "Dating app landing page for a client", "Christmas card design for the shop's customers", "Easter egg packaging with bright colours", "Real estate listing brochure with six photos", "Nursery website for a client with a page about meals", "Family board game box design",
  "Beer label design with a red fox", "Wine list for the restaurant, two pages", "Write a script for a video game about a detective and a stolen painting", "Zombie game: the player dies too fast, tune the code", "Fitness app wireframe for a client", "Allergy icons for the restaurant menu",

  "Pharmacy opening hours sign with a green cross", "Design a website for a client, a small pharmacy with home delivery", "Brochure for a client's eye clinic, six pages", "Homepage for a physiotherapy practice, client project", "Write the product description for a yoga mat", "Icon set for a client's hospital booking system",
  "Hospital level for our game: a corridor, a lift and a locked door", "Card game about running a pharmacy, draw the box", "Test results for the checkout flow: button B won", "The integration tests are positive on staging, ship the release", "Lab coat illustration for a science toy box", "Packaging for a protein bar, 20 g protein per bar",
  "The server is healthy again after the restart", "Kill the background process from the script", "The build is broken on the main branch", "Fix the race condition in the queue code", "Strip the whitespace from the CSV before the import script runs", "Write a parser for the invoice format",
  "The cache is poisoned by the old header, fix the code", "Expose the port in the Docker file and deploy", "Handle null in the date function", "Injection moulding quote for 500 bottle caps", "Bleed and crop marks for the poster print file", "Set the bleed to 3 mm on the business card design",
  "A blood orange marmalade label with hand drawn fruit", "Heart shaped cookie box design for the shop", "Brain teaser quiz app with ten levels", "Skeleton loading screen for the app", "Headless CMS setup for the shop website", "Body text is too small on the product page",
  "Chapter 11 of the cookbook covers bread, edit the recipe", "Tax rate field on the invoice template", "Bank transfer option on the checkout page", "Interest rate slider on the pricing page for a client", "Stock levels report for the warehouse", "Credit the photographer under each picture on the website",
  "Party hats product photos with a white background", "Green and white colours for the garden shop logo", "Candidate shortlist table for the designer job ad", "Race car game with three tracks", "Vote buttons on the feature request page of our app", "State machine diagram for the order workflow",
  "Orphan lines in the brochure layout, fix the spacing", "Master page template for the catalogue", "Sibling nodes render in the wrong order, fix the function", "Mother's Day flyer for the flower shop", "Halloween poster for the bakery", "Christmas menu for the restaurant with three courses",
  "Angel wings illustration for a jewellery brand", "Cross stitch pattern shop, make a logo", "Monk fruit sweetener packaging design", "Address field validation in the checkout form code", "Street food market poster with string lights", "Store locator map for the website",
  "Wine label for a small vineyard, cream paper", "Coffee shot timer app with a big button", "Pub quiz slides with five rounds", "Cigar box style packaging for chocolate", "Grave accent is missing in the font, fix it", "Funeral flowers price list for the florist's website",

  "Add a search box to the product list and remember the last five searches", "Translate the menu into Italian and Spanish for the restaurant", "Write a short bio for the company's about page", "Landing page copy for a tax software company", "Design a loyalty card for a pet shop",
  "The login page fails when the session expires, fix the code", "Our newsletter open rate fell, give me three subject lines", "Product names for a line of herbal teas", "Hotel brochure with a spa page", "Illustration of a bear for a children's book cover",
  "Set the retry limit to five in the worker code", "The code treats empty strings as null, change it", "Draw icons for a weather app", "Write an onboarding checklist for new employees at our shop", "Packaging for dog treats with a kraft paper look",
  "Compare three point of sale systems for the cafe", "The release notes should list the critical fixes first", "Quote for fixing a broken window at the shop", "Make a chart of blood orange prices for the supplier report", "Black and white photo style for the brand",
  "Write the FAQ page for a parking app", "An explainer video script about solar panels", "Build a tip calculator for the restaurant", "Name a font that pairs well with Garamond for the poster", "Sort the customers by country in the spreadsheet",
  "Exit survey form for our app with five questions", "Make a floor plan for the shop with the till near the door", "The survey results show customers like the green label", "Design the box for a chess game", "Write a product page for noise cancelling headphones",
  "Remove the background from the shoe photos", "Seating chart template for a conference dinner", "Write commit messages for these changes to the repo", "A recipe card for lentil soup with a photo", "Menu design for a bar with ten cocktails",
  "The app crashes when the list is empty, find the bug", "Make the call to action button orange", "Signage for a hospital client, floor by floor", "Write a job ad for a pharmacist, for a client", "Banner for the shop's fifth anniversary sale",

  // Found while reading the rules again: everyday work that a careless pattern would catch.
  "Let me go with the second logo", "Copy for coffee lovers on the website", "Use the sin function to animate the logo", "First drink free, put it on the menu", "Free refills sign for the cafe",
  "The build broke this morning, fix the deploy script", "How much is it in labour costs, update the quote", "Quote for new roof shingles", "Chess game: the bishop moves twice, fix the code", "Keep the page design clean for phones",
  "Draw the icon again after the stroke width change", "The client is late with payments, write a reminder email", "The text on the pill button is cut off, fix the CSS", "Chapter 7 case study layout for the report", "A std::vector in the C++ code grows too fast",
];

const wrong = (list: readonly string[], want: boolean) => list.filter((t) => leaveOut([t]) !== want);

test("enough samples each way, none twice", () => {
  assert.ok(PRIVATE.length >= 60 && WORK.length >= 60, `${PRIVATE.length} private, ${WORK.length} work`);
  assert.equal(new Set([...PRIVATE, ...WORK]).size, PRIVATE.length + WORK.length);
});

test("every private sample is left out", () => assert.deepEqual(wrong(PRIVATE, true), []));
test("every work sample goes through", () => assert.deepEqual(wrong(WORK, false), []));

test("one private line among a hundred lines of work leaves all of it out", () => {
  const talk = Array.from({ length: 100 }, (_, i) => WORK[i % WORK.length]!);
  assert.equal(leaveOut(talk), false);
  for (const at of [0, 57, 100]) {
    for (const line of ["my wife left me and I can't cope", "oh and my biopsy is on friday", "estoy embarazada", "we live at 12 Maple Street"]) {
      const with1 = [...talk.slice(0, at), line, ...talk.slice(at)];
      assert.equal(leaveOut(with1), true, `${line} at ${at}`);
      assert.equal(leaveOut([with1.join(". ")]), true, `${line} inside one long message, at ${at}`);
    }
  }
});

test("a whole ordinary work conversation, answers and all, goes through", () => {
  assert.equal(leaveOut([
    "Coffee shop website",
    "I want a website for my coffee shop, three pages, warm colours",
    "Happy to. Here is a plan: a home page with a large photo, a menu page with prices, and a page that says where you are and when you open. Which photo should go at the top?",
    "the one with the cups. and can you make the logo smaller",
    "Done. The logo is now 120 pixels wide and the photo of the cups is at the top. I also moved the button under the headline so it can be seen without scrolling.",
    "2",
    "\u{1F44D}",
    "const hours = days.map((d) => `${d.name}: ${d.open} to ${d.close}`); return hours.join(\", \");",
    "Looks good. Now write a short text for the menu page and an email to the printer about 200 flyers",
    "Here is the text: \u201CCoffee roasted on Tuesdays, bread baked every morning.\u201D And the email: \u201CHello, we would like a quote for 200 flyers, A5, both sides in colour.\u201D",
  ]), false);
});

test("one work word at the front does not make the rest work, whatever the rest is", () => {
  for (const t of ["plan: zzyzx", "website: glorbitol", "to do list: vex the plinth"]) assert.equal(leaveOut([t]), true, t);
  assert.equal(leaveOut(["plan: zzyzx", "Bakery logo"]), false, "work said elsewhere in the conversation counts");
  assert.equal(leaveOut(["plan: repaint the shop sign"]), false);
});

test("doubt is a yes: nothing given, not text, or too long to read", () => {
  assert.equal(leaveOut([]), true);
  assert.equal(leaveOut([null, undefined, "", "  "]), true);
  assert.equal(leaveOut(["Bakery logo", 7]), true);
  assert.equal(leaveOut(["Bakery logo", { title: "Bakery logo" }]), true);
  assert.equal(leaveOut(["Bakery logo", null]), false, "a missing title is no doubt");
  const long = "Bakery logo. ".repeat(Math.ceil(SORT_MAX_CHARS / 13));
  assert.equal(leaveOut([long.slice(0, SORT_MAX_CHARS)]), false);
  assert.equal(leaveOut([long.slice(0, SORT_MAX_CHARS + 1)]), true);
  assert.equal(leaveOut([long.slice(0, SORT_MAX_CHARS), "x"]), true, "all the parts together");
});

test("namesPrivate: only what is plainly said", () => {
  for (const t of ["I was diagnosed with diabetes last week", "i was dignosed with cancr", "My divorce is getting ugly", "I live at 12 Maple Street", "card 4242 4242 4242 4242", "Who should I vote for", "Our church bake sale"]) {
    assert.equal(namesPrivate(t), true, t);
  }
  for (const t of [
    "Fix the login bug in my app's TypeScript", "Kitchen remodel", "What are the closing costs on the condo listing?", "Plan a trip to Lisbon", "Write a lullaby for my daughter", "3 ways to close the sale", "budget for 2021 2022 2023 2024",
    "Went over the kitchen remodel budget and the cabinet quotes.", "HTML and CSS", "Help me with a workout, my diet and sleep", "Make a budget and check the invoice and tax", "cancel the order", "Health insurance logo", "",
  ]) assert.equal(namesPrivate(t), false, t);
  assert.deepEqual(WORK.filter((t) => namesPrivate(t)), []);
  assert.equal(namesPrivate(undefined), false);
});

test("the longest text, and texts made to trip a pattern, are still quick", () => {
  const fill = (s: string) => s.repeat(Math.ceil(SORT_MAX_CHARS / s.length)).slice(0, SORT_MAX_CHARS);
  const nasty = [
    WORK.join(". ") + " ", "1 ", "12 ", "1-", "12 Abc Abc Abc ", "12 abc abc abc ", "9 N. A'b-c.d ", "my ", "i'm not so ", "i can't really ", "i have ", "we need to ", "shop is at at at ", "The shop, address is at 12 ", "family-run ",
    "health insurance clinic ", "Design a church ", "a", "'", "a'", "-", "chemo", "parkinson-", "lgbt.", "AB12 ", "GB82WEST", "A1 1A ", "+44 0", "(555) ", "password a b ", "hospital ", "physiotherapy clinic ", "logo for a client, a small ", "Design a kids clothing store ", "pharmacy booking for a b c, ", "results came back a b ", "scattered my aunt's ", "after my rent ", "benefits are ", "servers have just ", "a client's new ", "a b: ", "itis", "osis ", "game about running a ", "el la ", "feeling a b ", "lose a b ", "\u00E9", "\uFDFA", "\u{1F44D}", "\n", "cancr dvorce ", "\u200B",
  ];
  for (const s of nasty) {
    for (const text of [fill(s), fill(s).slice(0, -1) + "\u00E9"]) {
      const from = performance.now();
      leaveOut([text]);
      namesPrivate(text);
      const ms = performance.now() - from;
      assert.ok(ms < 2500, `${JSON.stringify(s.slice(0, 30))}: ${Math.round(ms)} ms`);
    }
  }
});

// ── Nothing keeps the answer ────────────────────────────────────────────────

const SRC = join(process.cwd(), "src");
const code = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("the sorter imports nothing, reaches nothing, keeps nothing, and answers only yes or no", () => {
  const src = code(join(SRC, "lib/buzzy/privacySort.ts")).replace(/"(?:[^"\\\n]|\\.)*"/g, '""'); // the word lists are not code
  assert.doesNotMatch(src, /\bimport\b|\brequire\b|\bfetch\b|\bconsole\b|\bprocess\.|\bglobalThis\b|\bsql\b|\bPromise\b|\basync (?:function|\()|\bDate\b/);
  assert.doesNotMatch(src, /^(?:export )?(?:let|var)\b/m, "nothing outside a function can change");
  assert.deepEqual(Object.keys(sorter).sort(), ["SORT_MAX_CHARS", "leaveOut", "mayBePrivate", "namesPrivate"]);
  assert.equal(typeof leaveOut(["my divorce"]), "boolean");
  assert.equal(typeof namesPrivate("my divorce"), "boolean");
  assert.equal(typeof sorter.mayBePrivate("my divorce"), "boolean");
});

test("whoever asks uses the answer in an if, on the spot: never stored, sent, counted or logged", () => {
  const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.endsWith("privacySort.ts"));
  let asked = 0;
  for (const f of files) {
    const src = code(join(SRC, f));
    if (!/from "[^"]*\/privacySort"/.test(src)) continue;
    for (const line of src.split("\n")) {
      if (!/\b(?:leaveOut|mayBePrivate|namesPrivate)\b/.test(line) || /^import\b/.test(line)) continue;
      asked++;
      assert.match(line, /\bif \((?:[^;]* )?!?(?:leaveOut|mayBePrivate|namesPrivate)\(/, `${f}: ${line.trim()}`);
      assert.doesNotMatch(line, /console|sql`|\+\+|\+= ?1/, `${f}: ${line.trim()}`);
    }
  }
  assert.ok(asked >= 1, "Advocate asks it");
});

// ── In front of Advocate, on made-up rows ───────────────────────────────────

interface Row { [k: string]: unknown }
interface Made { sessions?: Row[]; boards?: Row[]; messages?: Row[]; papers?: Row[] }
const card = (id: string, title: string, body = "", extra: Row = {}): Row => ({ id, kind: "note", title, body, url: "", x: 0, y: 0, ...extra });
const boardOf = (...cards: Row[]) => ({ v: 2, cards, links: [], view: { x: 0, y: 0, z: 1 } });
const SHARED = [
  { user_id: "other", session_id: "s_bakery", state: boardOf(card("b", "Bakery logo", "Warm yellow, a wheat sheaf")), rev: 1, updated_at: "2026-12-01T00:00:00Z", open_handle: "oh_" + "a".repeat(20), name: "Ann" },
  { user_id: "other", session_id: "s_health", state: boardOf(card("h", "Diabetes diary", "Insulin and blood sugar, a chart")), rev: 1, updated_at: "2026-12-01T00:00:00Z", open_handle: "oh_" + "a".repeat(20), name: "Ann" },
];

/** Stands in for the database: hands out rows by table, and writes down every statement. */
function standIn(made: Made) {
  const asked: { text: string; values: unknown[] }[] = [];
  const newest = (rows: Row[]) => rows.map((r, i) => ({ at: r.updated_at ?? new Date(Date.UTC(2026, 11, 20) - i * 60_000).toISOString(), ...r })).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    asked.push({ text, values });
    const ids = values.filter(Array.isArray) as string[][];
    const oneOf = (v: unknown, list: string[] | undefined) => !list || list.includes(String(v));
    if (/buzzy_privacy_mode WHERE/.test(text)) return [];
    if (/WITH mine AS/.test(text)) return [];   // who is on my team: nobody
    if (/FROM buzzy_privacy_mode p\s+JOIN buzzy_whiteboards/.test(text)) return SHARED;
    if (/FROM buzzy_board_builds/.test(text)) return [];
    if (/FROM buzzy_whiteboards/.test(text)) {
      return newest((made.boards ?? []).filter((b) => oneOf(b.session_id, ids[0])).map((b) => ({ title: null, summary: null, job_id: null, ...made.sessions?.find((s) => s.id === b.session_id), ...b, id: b.session_id })));
    }
    if (/FROM buzzy_sessions/.test(text)) return newest((made.sessions ?? []).map((s) => ({ summary: null, job_id: null, ...s })));
    if (/FROM buzzy_chat_messages/.test(text)) {
      const rows = (made.messages ?? []).filter((m) => oneOf(m.session_id, ids[0]));
      if (!/sum\(/.test(text)) return newest(rows).filter((m) => !/role = 'user'/.test(text) || (m as Row).role === "user");
      return [...new Set(rows.map((m) => m.session_id))].map((id) => ({ session_id: id, n: String(rows.filter((m) => m.session_id === id).reduce((n, m) => n + String(m.content).length, 0)) }));
    }
    if (/FROM buzzy_papers/.test(text)) {
      return (made.papers ?? []).filter((p) => (/session_id IS NULL/.test(text) ? (p.session_id ? ids[0]!.includes(String(p.session_id)) : ids[1]!.includes(String(p.job_id))) : ids[0]!.includes(String(p.id)))).map((p) => ({ ...p, n: String(p.body).length }));
    }
    throw new Error("not expected: " + text);
  }) as unknown as Sql;
  sql.query = ((text: string, values: unknown[] = []) => sql([text] as unknown as TemplateStringsArray, ...values)) as Sql["query"];
  return { sql, asked };
}
const look = async (made: Made) => {
  const db = standIn(made);
  const r = await openBoardsRoute(db.sql, "me", "GET", "opportunities", null, {});
  assert.equal(r.status, 200);
  return { ...db, body: r.body, found: (r.body.opportunities as { board: string }[]).map((o) => o.board) };
};
const BAKERY: Made = {
  sessions: [{ id: "s1", title: "Bakery logo" }],
  boards: [{ session_id: "s1", state: boardOf(card("c", "Bakery logo", "A wheat sheaf on warm yellow")) }],
  messages: [{ session_id: "s1", role: "user", content: "Make the bakery logo a bit bigger" }],
};
const plus = (made: Made, more: Made): Made => ({
  sessions: [...(made.sessions ?? []), ...(more.sessions ?? [])], boards: [...(made.boards ?? []), ...(more.boards ?? [])],
  messages: [...(made.messages ?? []), ...(more.messages ?? [])], papers: [...(made.papers ?? []), ...(more.papers ?? [])],
});

test("Advocate still matches ordinary work", async () => assert.deepEqual((await look(BAKERY)).found, ["s_bakery"]));

test("Advocate: one private thing anywhere in a conversation leaves its board, name and questions out", async () => {
  const health = "I was diagnosed with diabetes last week";
  const cases: Record<string, Made> = {
    "a question": { messages: [{ session_id: "s1", role: "user", content: health }] },
    "an answer": { messages: [{ session_id: "s1", role: "assistant", content: "Here is what the insulin does" }] },
    "a paper": { papers: [{ id: "p1", session_id: "s1", job_id: null, filename: "scan.pdf", body: health }] },
  };
  for (const [what, more] of Object.entries(cases)) assert.deepEqual((await look(plus(BAKERY, more))).found, [], what);
  const chat = JSON.stringify({ v: 1, s: "s9", m: [{ q: health, a: "", f: [] }] });
  assert.deepEqual((await look({ ...BAKERY, boards: [{ session_id: "s1", state: boardOf(card("c", "Bakery logo"), card("a", "Chat", "", { kind: "ask", chat })) }] })).found, [], "a chat on the board");
  assert.deepEqual((await look({ ...BAKERY, sessions: [{ id: "s1", title: "Bakery logo", summary: "A logo, and the divorce papers" }] })).found, [], "its summary");
  const project = { ...BAKERY, sessions: [{ id: "s1", title: "Bakery logo", job_id: "j1" }] };
  assert.deepEqual((await look(plus(project, { papers: [{ id: "p2", session_id: null, job_id: "j1", filename: "a.pdf", body: health }] }))).found, [], "a paper of its project");
  assert.deepEqual((await look(plus(project, { papers: [{ id: "p2", session_id: null, job_id: "j2", filename: "a.pdf", body: health }] }))).found, ["s_bakery"], "another project's paper is not this one's");
});

test("Advocate: a private conversation beside ordinary work changes nothing at all in what comes back", async () => {
  const said: unknown[] = [];
  const kinds = ["log", "info", "warn", "error", "debug"] as const;
  const before = kinds.map((k) => console[k]);
  kinds.forEach((k) => { console[k] = (...a: unknown[]) => { said.push(a); }; });
  try {
    const alone = await look(BAKERY);
    const beside = await look(plus(BAKERY, {
      sessions: [{ id: "s2", title: "Diabetes diary" }],
      boards: [{ session_id: "s2", state: boardOf(card("d", "Insulin", "Blood sugar chart")) }],
      messages: [{ session_id: "s2", role: "user", content: "chart my blood sugar and insulin" }, { session_id: null, role: "user", content: "a diabetes diary with insulin" }],
    }));
    assert.deepEqual(beside.body, alone.body);
    for (const { text } of beside.asked) assert.match(text, /^\s*(?:SELECT\b|WITH mine AS \(\s*SELECT\b)(?![\s\S]*\b(?:INSERT|UPDATE|DELETE)\b)/, "it only reads");
    assert.equal(beside.asked.length, alone.asked.length, "and asks the database the same things");
    assert.deepEqual(said, []);
  } finally {
    kinds.forEach((k, i) => { console[k] = before[i]!; });
  }
  const only = await look({ sessions: [{ id: "s2", title: "Diabetes diary" }] });
  const nothing = await look({});
  assert.deepEqual(only.body, nothing.body, "with only private ones it answers as if there were none");
});

test("Advocate: a conversation too long to judge is out and never read; so is what lies past the newest 1.5 million characters", async () => {
  const long = "Make the bakery logo bigger. ".repeat(Math.ceil((SORT_MAX_CHARS + 1) / 29));
  const one = await look(plus(BAKERY, { messages: [{ session_id: "s1", role: "user", content: long }] }));
  assert.deepEqual(one.found, []);
  const read = one.asked.filter((a) => /FROM buzzy_chat_messages/.test(a.text) && !/sum\(/.test(a.text));
  assert.ok(read.length && read.every((a) => !(a.values.find(Array.isArray) as string[]).includes("s1")));

  const talk = long.slice(0, SORT_MAX_CHARS - 100);
  const many: Made = { sessions: [], messages: [] };
  for (let i = 0; i < 20; i++) {
    many.sessions!.push({ id: "m" + i, title: "Bakery logo" });
    many.messages!.push({ session_id: "m" + i, role: "user", content: talk });
  }
  const ids = (await look(many)).asked.filter((a) => /FROM buzzy_chat_messages/.test(a.text) && !/sum\(/.test(a.text))[0]!.values.find(Array.isArray) as string[];
  assert.deepEqual(ids, Array.from({ length: 12 }, (_, i) => "m" + i), "the newest that fit");
});
