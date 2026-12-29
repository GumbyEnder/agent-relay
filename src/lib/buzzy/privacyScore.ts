/**
 * The second way privacyFirst.ts looks at a sentence: word by word, with a small weight for each (issue #874).
 *
 * The patterns in privacyFirst.ts know what they were told. People say private things in ways nobody thought of,
 * so here every word, every pair of words and every KIND of word (family, body, debts, hiding, things made for work)
 * has a weight that says how much it sounds like somebody's life or like work. The weights are added up.
 * They were not made up by hand: scripts/build-privacy-weights.ts works them out from the made-up sentences in
 * fixtures/hive and writes privacyWeights.ts. Same sentences in, same weights out. No model, no network, no package.
 *
 * What it can do is measured on sentences it did not learn from (docs/beezilla/HIVE.md, "The order of things").
 */
import { WEIGHTS } from "./privacyWeights";

/** Kinds of words. One word can only say so much: "stents" may never have been seen, but it is a word about illness. */
const KINDS: Record<string, string> = {
  kin: "son sons daughter daughters child children kid kids mother father mom mum mam mama papa dad daddy mummy parent parents brother brothers sister sisters grandma grandpa grandmother grandfather granny gran nan nana grandad granddad grandson granddaughter grandchild grandchildren grandkids uncle uncles aunt auntie cousin cousins niece nephew twin twins baby babies toddler teenager newborn stepson stepdaughter stepfather stepmother stepdad stepmum inlaw inlaws godson orphan family relatives relative boy girl boys girls",
  mate: "wife husband hubby spouse fiance fiancee boyfriend girlfriend bf gf ex exwife exhusband lover mistress widow widower missus",
  body: "back knee knees head stomach belly chest heart neck shoulder shoulders hip hips foot feet leg legs arm arms hand hands wrist wrists ankle finger fingers toe toes teeth tooth throat ear ears eye eyes skin lung lungs kidney kidneys liver spine jaw joints breast breasts womb bowel bowels bladder blood bone bones brain hair scalp eyesight hearing memory balance voice weight",
  ill: "ill illness sick sickness disease disorder syndrome cancer tumour tumor ms parkinsons alzheimers dementia diabetes diabetic insulin asthma epilepsy epileptic seizure seizures fits stroke stent stents bypass pacemaker transplant dialysis hiv aids hepatitis herpes infection virus covid pneumonia tb lupus arthritis crohns colitis stoma migraine migraines depression depressed anxiety anxious panic ptsd trauma ocd adhd autism autistic bipolar schizophrenia psychosis paranoia burnout breakdown anorexia bulimia miscarriage miscarried stillbirth stillborn pregnant pregnancy abortion infertile infertility ivf menopause lump tumours paralysed paralyzed blind deaf disabled disability wheelchair crutches dizzy faint fainted fainting numb tremor tremors shaking pain pains ache aches aching hurts cough coughing fever rash scar scars wound wounds bruise bruises bleeding insomnia sleepless overdose suicidal suicide amputated amputation prosthesis catheter remission relapse relapsed diagnosed diagnosis symptoms contagious allergic",
  care: "doctor doctors gp nurse nurses surgeon specialist consultant hospital clinic ward icu er ambulance surgery operation operated scan scans mri xray biopsy bloods results chemo chemotherapy radiotherapy dialysis transplant checkup prognosis radiation therapy therapist psychiatrist psychologist shrink counsellor counselor rehab detox hospice carer carers pills pill tablet tablets meds medication medicine prescription antidepressants antibiotics painkillers morphine methadone dose injection injections needles drip stitches cast treatment admitted discharged aa",
  drunk: "drink drinks drinking drank drunk sober sobriety alcohol alcoholic booze vodka whisky whiskey gin rum bottle bottles drugs weed cocaine coke heroin pills addict addicted addiction hungover high stoned smoke smoking dealer needle clean drop",
  feel: "afraid scared terrified ashamed shame guilty guilt lonely alone sad grief grieving heartbroken miserable hopeless worthless desperate furious jealous humiliated embarrassed exhausted empty lost grey heavy cry cries cried crying tears sob sobbing hate hates hated regret regrets miss misses missed love loves loved fear nightmares dread dreading unbearable trapped invisible betrayed",
  hide: "secret secrets secretly hide hides hid hiding hidden confess confessed confession lie lies lied lying pretend pretends pretending pretended fake faked faking nobody noone truth whisper promised swear swore sworn quiet silent silence discreet vague anonymous neutral suspicious suspect suspects guess guessing notice noticed notices finds found knows knew knowing know told tell tells telling mention mentioned mentions admit admitted cover covered curtain curtains sneak sneaking",
  faith: "god allah jesus christ lord pray prays praying prayed prayer prayers church mosque synagogue temple chapel mass priest pastor vicar imam rabbi monk nun bishop elder elders bible quran koran torah scripture ramadan eid lent easter shabbat sabbath kosher halal pork baptism baptised baptized communion confession faith faithful religion religious belief believe believed believer believing atheist muslim islam christian catholic catholicism protestant jewish jew judaism hindu buddhist sikh mormon jehovahs witness witnesses pentecostal evangelical orthodox sect cult congregation parish convert converted headscarf hijab veil turban kippah cross rosary sin sins sinner sinful heaven hell soul blessed blessing holy worship sermon choir tithe fasting menorah candles",
  party: "vote votes voted voting voter ballot election elections referendum party parties politics political politician government regime opposition president minister parliament dictator dictatorship protest protests protested demonstration demo march marched marches marching rally rallies strike strikers striking union unions petition activist activism leftist socialist communist communism conservative liberal labour nationalist nationalists fascist populist republican democrat revolution coup exile exiled dissident flag flags slogan leaflets propaganda informer informant censorship regimes war army soldier soldiers military",
  law: "police policeman cop cops officer officers arrest arrested jail prison prisoner cell bars inside sentence sentenced convicted conviction crime criminal court courts judge jury trial hearing verdict guilty lawyer solicitor prosecutor charges charged fine fined bail probation parole warrant raid raided searched testify testimony statement illegal illegally undocumented visa permit papers passport asylum immigration deported deportation refugee border smuggled stole steal stolen stealing theft thief fraud forged forgery tax inspector bailiff bailiffs licence license speeding assault restraining custody fingerprints record suspended",
  broke: "debt debts owe owes owed loan loans lender mortgage bankrupt bankruptcy broke overdrawn overdraft arrears evicted eviction repossessed foreclosure gamble gambled gambling casino bet bets betting pawn pawned pawnbroker poor poverty afford rent bills bill unpaid refused declined unemployed jobless redundant fired sacked benefits welfare dole foodbank salary wages wage payday savings borrow borrowed lent collector collectors instalments reminders",
  house: "house home flat apartment bedroom bed kitchen bathroom livingroom sofa couch garden shed cellar attic basement balcony door doors window windows gate lock locks locked unlocked lock key keys alarm neighbour neighbours neighbor neighbors street address landlord landlady roommate flatmate tenant caravan shelter homeless move moved moving lives live living driveway drive garage bell porch",
  hurt: "hit hits hitting beat beats beaten beating slap slapped punch punched kick kicked threw throws thrown smash smashed shout shouts shouted scream screams screamed yell yells threaten threatened threatens threat threats abuse abused abusive violent violence attack attacked assaulted raped rape stalker stalking stalks follow follows followed blackmail blackmailed harassed bully bullied bullying kill killed knife gun fight fights fighting",
  love: "kiss kissed kissing affair affairs cheated cheating cheat flirt flirting flirts date dates dating tinder grindr sex sexy naked nudes nude slept bedtime engaged marry married marriage wedding divorce divorced divorcing separated separation single romance romantic crush feelings jealous intimate condom virgin escort porn ring toothbrush pictures messages texts",
  self: "gay lesbian bi bisexual queer trans transgender straight closet closeted nonbinary asexual gender black white asian arab roma gypsy traveller immigrant foreigner accent surname caste tribe race racist adopted orphanage illiterate dyslexic dyslexia stutter stammer read class origins ancestry birth born age",
  dead: "die dies died dying dead death deceased funeral funerals buried burial bury grave graves cemetery ashes coffin mourning late passed killed deathbed will inheritance inherited inherit",
  gone: "left leave leaves leaving packed walked ran disappeared vanished gone away returned back split ended blocked ignored ignores stopped anymore longer",
  when: "yesterday tonight night nights midnight morning mornings evening evenings weekend weekends monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october november december christmas spring summer autumn winter week weeks month months year years ago since until",
  made: "invoice invoices brochure brochures flyer flyers flier fliers poster posters logo logos website websites site webpage page pages banner banners tagline taglines slogan slogans ad ads advert adverts newsletter newsletters blog blogs post posts article articles press pricelist menu menus template templates label labels packaging slide slides deck presentation presentations infographic infographics chart charts spreadsheet spreadsheets sheet sheets dashboard leaflet leaflets handout handouts sign signs signage card cards catalogue catalogues catalog podcast podcasts trailer jingle script scripts novel chapter story stories quiz course courses lesson lessons game games app apps faq proposal proposals pitch quote quotes caption captions song songs lyrics poem cover badge badges sticker stickers voucher vouchers headline headlines blurb table tables checklist checklists form forms guide manual map plan calendar illustration picture drawing icons mockup scene play comic cartoon bookmark booklet brochure programme agenda rota roster schedule timetable list lists text texts email mail letter bio speech toast note",
  tale: "novel novels chapter chapters heroine hero heros villain character characters detective scene scenes plot play film movie comic cartoon story stories storyline fiction lyrics song verse poem actor actress episode podcast game games puzzle prop props act draw drawing picture photo photos painting museum exhibition thriller musical opera soap series documentary magazine article book",
  other: "client clients customers customer patients visitors readers members charity agency firm council publisher organisers launch our we were sells offers",
  shop: "client clients customer customers company companies business businesses shop shops store stores brand brands supplier suppliers vendor agency agencies startup firm firms bakery salon cafe restaurant studio gym pharmacy charity marketing sales sell sells selling product products wholesale retail freelance audience readers subscribers patients attendees members conference fair deliverables revenue designer photographer realtor plumber plumbing catering landscaping workshop warehouse office team staff crew colleague colleagues employee employees boss manager trainees volunteers association council museum library school hotel pub bar brewery printer printers museum centre center office club venue guests visitors users editor publisher",
  ask: "write make design draft create build translate outline summarize summarise redesign redo compare explain generate prepare put add fix find draw set turn give describe research edit need want please pls help can could plan rewrite check show delete sort move shorten change calculate count suggest name label",
  look: "font fonts colour color colours colors blue red green yellow mint gold black bold thin thinner bigger smaller size sizes layout columns column row rows header footer margin rounded round square a4 a5 a3 pdf format version versions line lines words characters title subtitle minimalist style tone warm friendly funny plain simple short calm cheeky playful modern draft",
};
const KIND = new Map<string, string[]>();
for (const [kind, list] of Object.entries(KINDS)) for (const w of new Set(list.split(" "))) KIND.set(w, [...(KIND.get(w) ?? []), kind]);
const I_WORDS = new Set("i im ive id ill my me mine myself we were weve our us ours".split(" "));
const THEY = new Set("he she him her his hers hes shes they them their theyre".split(" "));

/** The word without its ending, so that "stolen kisses" and "a kiss" are not strangers. Rough, and that is enough. */
const stem = (w: string): string => w.length < 5 ? w : w.replace(/(?:ings?|ed|es|s|ly|er)$/, "").replace(/(.)\1$/, "$1");

/** What there is to weigh in one piece of folded text (small letters, no accents). Each thing counts once. */
export function featuresOf(s: string, around: ReadonlySet<string> = NOTHING): Set<string> {
  const out = new Set<string>();
  const words = s.replace(/'/g, "").match(/[a-z]+|\d+/g) ?? [];
  let before = "^", kindBefore = "^";
  let self = false, they = false;
  const kinds = new Set<string>();
  for (const raw of words) {
    const w = /^\d/.test(raw) ? "#" + Math.min(raw.length, 5) : raw;
    const who = I_WORDS.has(w) ? "I" : THEY.has(w) ? "THEY" : "";
    if (who === "I") self = true; else if (who) they = true;
    const of = KIND.get(w) ?? NONE;
    const st = stem(w);
    out.add(st);
    out.add(before + " " + st);
    // The same pair by kind: "my KIN", "KIN LEFT".
    const as = who || (of[0] ? of[0].toUpperCase() : st);
    if (as !== st || kindBefore !== before) out.add(kindBefore + " " + as);
    for (const k of of) { kinds.add(k); out.add("K:" + k); }
    before = st; kindBefore = as;
  }
  if (self) out.add("K:I");
  if (they) out.add("K:THEY");
  for (const k of around) out.add("C:" + k);
  let life = 0, work = 0;
  for (const k of kinds) {
    if (self) out.add("I+" + k);
    if (they) out.add("THEY+" + k);
    if (WORKING.has(k)) work += 1; else if (k !== "when") life += 1;
  }
  out.add("life" + Math.min(life, 4));
  out.add("work" + Math.min(work, 4));
  out.add(words.length < 5 ? "len0" : words.length < 10 ? "len1" : words.length < 20 ? "len2" : "len3");
  return out;
}
const NONE: readonly string[] = [];
const NOTHING: ReadonlySet<string> = new Set();
const WORKING = new Set(["made", "shop", "ask", "look", "tale", "other"]);

/** What the whole sentence is about, for each of its parts: "drinks too much" is a life, and in a novel it is the plot. */
function aroundOf(s: string): Set<string> {
  const out = new Set<string>();
  for (const w of s.replace(/'/g, "").match(/[a-z]+/g) ?? []) for (const k of KIND.get(w) ?? NONE) if (k === "tale" || k === "other") out.add(k);
  return out;
}

/** Kinds that are hardly ever said but of a life. Not the ones every sentence is full of ("know", "last", "door"). */
const OF_A_LIFE = new Set(["kin", "mate", "body", "ill", "care", "drunk", "faith", "party", "law", "broke", "hurt", "love", "self", "dead"]);
/** The words about a life in a folded text. */
export const lifeWords = (s: string): string[] => (s.replace(/'/g, "").match(/[a-z]+/g) ?? []).filter((w) => KIND.get(w)?.some((k) => OF_A_LIFE.has(k)));

/** "My chemotherapy schedule": it is theirs, whatever else the sentence is about. */
const OF_ONES_OWN = new Set(["ill", "care", "drunk", "faith", "law", "broke", "self"]);
export function saysItIsTheirs(s: string): boolean {
  const w = s.replace(/'/g, "").match(/[a-z]+/g) ?? [];
  return w.some((x, i) => x === "my" && [w[i + 1], w[i + 2]].some((y) => KIND.get(y ?? "")?.some((k) => OF_ONES_OWN.has(k))));
}

/** Is there a word of work in it? Asking for something ("write", "help") is not one by itself. */
export const hasWork = (s: string): boolean => (s.replace(/'/g, "").match(/[a-z]+/g) ?? []).some((w) => KIND.get(w)?.some((k) => k !== "ask" && k !== "look" && WORKING.has(k)));

const CUTS = /[,;:()]|\.\s|\s-\s| (?=(?:so|but|because|and i|and he|and she|and my|and we|and they|can you|can u|could you|please|help me|i need)\b)/;
/**
 * The sentence, and its parts that say something by themselves, each with what there is to weigh in it. People say both in one
 * breath: "had two stents put in tuesday, need a roofing schedule". Weighed as a whole, the roof would hide the heart.
 */
export function partsOf(s: string): Array<Set<string>> {
  const around = aroundOf(s);
  const cuts = s.split(CUTS).filter((p) => (p.match(/[a-z]+/g)?.length ?? 0) >= 4);
  return (cuts.length > 1 ? [s, ...cuts] : [s]).map((p) => featuresOf(p, around));
}

const TABLE = new Map(WEIGHTS.split("|").filter(Boolean).map((e) => { const at = e.lastIndexOf("="); return [e.slice(0, at), Number(e.slice(at + 1)) / 100] as const; }));
const BASE = TABLE.get("*") ?? 0;
/** Which topic a kind of word belongs to, for the ones that have one. */
const TOPIC: Record<string, string> = {
  kin: "family", mate: "family", hurt: "family", dead: "family", body: "health", ill: "health", care: "health", drunk: "health",
  faith: "religion", party: "politics", law: "law", broke: "money_trouble", house: "home", love: "love", self: "identity",
};
/**
 * How much one sentence sounds like somebody's life: the part of it that does the most. Above 0 it is more like a life than
 * like work. `topic` is a guess from the kinds of words in it; family when there is none, as for everything between people.
 */
export function lifeScore(s: string): { score: number; topic: string; work: boolean } {
  let top = -Infinity, best: Set<string> = new Set();
  for (const part of partsOf(s)) {
    let sum = BASE;
    for (const f of part) sum += TABLE.get(f) ?? 0;
    if (sum > top) { top = sum; best = part; }
  }
  let topic = "family", most = 0;
  for (const [kind, name] of Object.entries(TOPIC)) {
    if (!best.has("K:" + kind)) continue;
    const w = 0.01 + Math.max(0, TABLE.get("K:" + kind) ?? 0) + Math.max(0, TABLE.get("I+" + kind) ?? 0);
    if (w > most) { most = w; topic = name; }
  }
  return { score: top, topic, work: hasWork(s) };
}
