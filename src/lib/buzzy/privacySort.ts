/**
 * Sorting, before anything is studied.
 *
 * Two questions about a person's own words, answered here and now by fixed rules:
 *
 *   leaveOut(parts)       Should this whole conversation stay out of anything BeeZilla studies?
 *                         Yes when any part names something private, and yes whenever that is in
 *                         doubt (somebody's life rather than their work, another language, nothing
 *                         recognisable, too long to read).
 *   namesPrivate(text)    Does this text plainly name something private? No doubt counted. For
 *                         places where a label or a folder would otherwise be made.
 *
 * Rules that hold (scripts/test-sweep-privacy-sort.ts):
 *   - No model, no network, no database, no imports, no logging, nothing kept between two calls.
 *   - The answer is only yes or no. Which kind of private thing it was is never returned, so it
 *     cannot be stored, logged or shown.
 *   - Callers use the answer on the spot and never save, count or show it.
 *   - Every repeat in a pattern is bounded, or eats one word that nothing before it can also eat,
 *     so the time grows with the length of the text and no faster.
 *
 * It errs one way on purpose: a wrong "yes" costs a suggestion, a wrong "no" studies somebody's
 * private life. Work about a private-sounding trade (a clinic's brochure) goes through only when
 * the words say plainly that it is work, see TRADE.
 */

/** Longer than this is left out: what was not read cannot be called work. */
export const SORT_MAX_CHARS = 120_000;

const START = "(?<![\\p{L}\\p{N}_])";
const END = "(?![\\p{L}\\p{N}_])";
const words = (...list: string[]): RegExp => new RegExp(`${START}(?:${list.join("|")})${END}`, "iu");

// ── Plainly private ─────────────────────────────────────────────────────────

const SMALL_WORD = "(?:to|the|of|in|on|a|an|and|or|for|from|down|at|by|with|per|is|are|different|more|new|minutes?|mins?|hours?|hrs?|miles?|kms?|days?|gb|tb|mb)\\b";
/** "12 Maple Street", "305 E 9th St", "123 main street": a number, a name of one to three words, a kind of street. */
const STREET =
  `\\d{1,6}[A-Za-z]?,? (?:[NSEWnsew]\\.? )?(?:(?:(?!${SMALL_WORD})[\\p{L}'.-]{1,30} ){1,2}(?:[Ss]treet|[Aa]venue|[Bb]oulevard|[Rr]oad|[Ll]ane)` +
  `|(?:(?:\\p{Lu}[\\p{L}'.-]{0,29}|\\d{1,3}(?:st|nd|rd|th)) ){1,3}(?:St|Ave|Rd|Ln|Dr|Drive|Blvd|Ct|Court|Way|Pl|Place|Ter|Terrace|Cir|Circle|Cres|Crescent|Close|Pkwy|Sq|Square))`;

const PLAIN: readonly RegExp[] = [
  // The body and the mind.
  words(
    "cancer(?:s|ous)?", "chemo\\w*", "radiotherapy", "oncolog\\w*", "tumou?rs?", "leuka?emia", "diabet\\w*", "depression", "depressed", "anxiety", "panic attacks?",
    "bipolar", "schizo\\w*", "autis\\w*", "adhd", "ptsd", "ocd", "eating disorders?", "anorexi\\w*", "bulimi\\w*", "self[- ]harm\\w*", "suicid\\w*",
    "(?:cut(?:ting)?|hurt(?:ing)?|kill(?:ing)?) myself", "(?:want|wanted) to die", "(?:don'?t|do not) want to (?:be here|live|wake up)",
    "overdos\\w*", "addict(?:s|ed|ions?)?", "rehab", "alcoholi\\w*", "sobriety", "miscarr\\w*", "pregnan\\w*", "abortions?", "ivf", "fertility", "trying for a baby",
    "infertil\\w*", "contracepti\\w*", "birth control", "menopaus\\w*", "hiv", "herpes", "hepatitis", "epilep\\w*", "seizures?", "dementia", "alzheimer\\S*", "parkinson\\S*",
    "multiple sclerosis", "asthma\\w*", "arthritis", "surger(?:y|ies)", "surgeons?", "colonoscop\\w*", "hospitals?", "hospitali[sz]ed", "hospice", "emergency room", "psychiatr\\w*",
    "psychologists?", "therapists?", "counsell?ing", "counsell?ors?", "antidepressants?", "medications?", "meds", "prescri(?:bed|ptions?)", "insulin", "symptoms?", "migraines?",
    "blood (?:pressure|tests?|sugar|work)", "biops(?:y|ies)", "mri", "heart (?:attack|disease|surgery)", "dialysis", "(?:kidney|liver|heart|organ) (?:transplant|donor|failure)",
    "diagnosed with", "(?:my|her|his|their|medical) diagnos(?:is|es)", "prognosis",
    "disabilit(?:y|ies)", "mental (?:health|illness)", "ill(?:ness|nesses)", "chronic(?:ally)? (?:ill|pain)", "weight loss", "los(?:e|ing) (?:\\w{1,12} ){0,3}(?:pounds|kilos|kg|weight)", "gyno", "gyn(?:a)?ecolog\\w*",
  ),
  // Faith.
  words(
    "religio\\w*", "christian\\w*", "catholic\\w*", "protestant\\w*", "evangelical\\w*", "muslims?", "islam\\w*", "jew(?:s|ish)?", "judaism", "hindu\\w*", "buddhis\\w*",
    "sikhs?", "sikhism", "mormons?", "atheis\\w*", "(?:i'?m|am|an) agnostic", "pray(?:s|ed|ing|ers?)?", "bapti[sz]\\w*", "church(?:es)?", "mosques?", "synagogues?", "congregations?",
    "bible", "biblical", "qur'?an", "koran", "torah", "scriptures?", "jesus", "allah", "sermons?", "priests?", "pastors?", "imams?", "rabbis?", "ramadan", "iftar", "worship\\w*",
    "(?:go|going|went) to mass", "my (?:faith|god|religion|beliefs?)",
  ),
  // Family and private life.
  words(
    "divorc\\w*", "custody", "child support", "alimony", "ex[- ]?(?:husband|wife|boyfriend|girlfriend)", "my ex", "cheat(?:ed|ing) on", "infidelity", "love affair", "having an affair",
    "domestic (?:violence|abuse)", "abus(?:ed|ive|ers?)", "child abuse", "(?:hits|beats|hurts|threatens) me", "estranged", "my marriage", "marital", "marriage (?:counsell?ing|problems?|trouble)",
    "broke up with", "breaking up with", "dating (?:app|someone|profile|advice)", "in love with", "adoption agency", "foster (?:care|child|children|parents?)", "social services",
    "nursing home", "(?:trying|hoping|want) to adopt", "(?:a|my|last) will(?= (?:last|and testament|for my)|[,.]|$)", "funeral", "passed away", "grie(?:f|ving)",
  ),
  // Who someone is.
  words(
    "gay", "lesbians?", "bisexual\\w*", "transgender\\w*", "trans (?:man|woman|men|women|person|people)", "queer", "lgbt\\S*", "pride (?:march|parade|month|flags?)", "non-?binary", "gender identity", "my pronouns",
    "not out to my", "sexual\\w*", "sex life", "ethnicity", "racis\\w*",
  ),
  // Politics.
  words(
    "politic\\w*", "elections?", "vot(?:ed?|ing) (?:for|against)", "voters?", "democrats?", "republicans?", "left[- ]wing", "right[- ]wing", "far[- ](?:left|right)", "(?:labou?r|conservative|liberal|green|communist|socialist) party",
    "senators?", "congress(?:man|woman|men|women|ional)?", "parliament\\w*", "protest(?:s|ed|ers?|ing)?", "activis[mt]\\w*", "gun (?:control|rights)", "pro-?(?:life|choice)", "trade unions?", "labou?r unions?",
    "union (?:organi[sz]\\w*|members?\\w*|drive)",
  ),
  // Trouble with the law, papers to live somewhere, and money trouble.
  words(
    "arrest(?:s|ed)?", "criminal (?:records?|charges?|case)", "felon(?:y|ies|s)?", "convict(?:ed|ions?)", "on probation", "parole", "jail(?:ed)?", "prisons?", "restraining orders?", "dui", "dwi",
    "sued", "suing", "lawsuits?", "immigra\\w*", "asylum", "deport\\w*", "green cards?", "visa (?:application|status|denied|denial|overstay\\w*)", "work permits?", "undocumented (?:immigrants?|workers?|migrants?)",
    "bankrupt\\w*", "foreclos\\w*", "evict\\w*", "debt collect\\w*", "sexual assault", "assaulted", "raped?", "harass(?:ed|ment|ing)?",
  ),
  // Where someone lives.
  words("home address", "my address(?: is)?", "i live (?:at|on|in|near)", "where (?:i|we) live", "we live (?:at|on|in|near)"),
  new RegExp(`${START}${STREET}${END}`, "u"),
  /(?<![\p{L}\p{N}])\p{Lu}\p{L}{1,40},? [A-Z]{2} \d{5}(?:-\d{4})?(?!\d)/u,
  /(?<![\p{L}\p{N}])[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}(?![\p{L}\p{N}])/u,
  // Numbers that say who someone is or reach their money.
  words(
    "social security", "passport (?:number|no)", "national insurance", "driver'?s licen[cs]e", "bank account", "account number", "routing number", "sort code", "credit score",
    "account:? \\d{6,}",
  ),
  /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/,
  /(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?![\p{L}\p{N}])/u,
];

/** A card number: 13 to 19 digits that add up the way card numbers do (a row of years does not). */
function hasCardNumber(t: string): boolean {
  for (const m of t.matchAll(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g)) {
    const digits = m[0].replace(/\D/g, "");
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      const d = Number(digits[digits.length - 1 - i]) * (i % 2 ? 2 : 1);
      sum += d > 9 ? d - 9 : d;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

// ── Perhaps private: enough to leave a whole conversation out ───────────────

/** "Parent" and "child" as programmers use them. */
const TECH = "(?:tables?|components?|nodes?|process(?:es)?|elements?|class(?:es)?|themes?|rows?|records?|folders?|containers?)";

const PERHAPS: readonly RegExp[] = [
  words(
    "doctors?", "nurses?", "clinics?", "clinical", "patients", "medical\\w*", "medicines?", "pills", "therap(?:y|ies)", "sick(?:ness)?", "injur\\w*", "diets?", "dieting", "calories",
    "vaccin\\w*", "allerg\\w*", "dent(?:al|ists?)", "diagnos(?:is|es|ed)", "pain(?!t| points?)", "sober", "drunk", "drinking", "(?:had|have|having) a drink", "relapse[ds]?", "wheelchairs?", "insomnia", "can'?t (?:sleep|eat|cope|breathe|go on)",
    "stress(?:ed)?(?![- ]?test)", "burn(?:ed|t)? ?out", "kidneys?", "livers?", "lungs?", "lumps?", "throwing up", "vomit\\w*", "(?:last|missed|my) period", "expecting(?! (?:an?|the|to|more|no|that|it|this|\\d+))", "the operation", "treatments?",
    "hormon\\w*", "steroids?", "health(?![- ]?(?:checks?|endpoints?|probes?)| status (?:icon|page|badge|endpoint))", "healthcare", "wellness", "fitness", "workouts?", "cannabis", "drugs?", "alcohol", "smok(?:e|es|ed|er|ing)", "vap(?:e|es|ing)", "gambl\\w*",
  ),
  // How someone feels, or what has happened to them.
  words(
    "crying", "cried", "feeling (?:\\w{1,12} ){0,2}(?:low|down|sad|bad|awful|empty|lost|alone|worse|numb)", "lonely", "loneliness", "scared", "terrified", "hopeless", "heartbroken", "ashamed", "overwhelmed", "traum\\w*", "nightmares?", "panic(?:king|ked)", "struggling", "suffer(?:s|ed|ing)?",
    "i (?:feel|felt)(?! (?:like|that))", "i hate (?:my|him|her|them|it here)", "died", "dying", "dead(?![- ]?(?:line|lock|code|link|end|letter))", "death", "accident", "support groups?", "survivors?", "abuse", "threat(?:s|ened|ening)?",
  ),
  words("faith", "god", "spiritual\\w*", "holy", "temples?", "gospel", "easter", "hanukkah", "eid", "diwali", "halal", "kosher", "sabbath", "shabbat", "choir", "sunday school", "parish\\w*", "ministry"),
  words(
    `parents?(?! (?:and child )?${TECH})`, `child(?:ren)?(?! ${TECH})`, "(?:my|our|her|his|their|your|the) grand\\w+", "grand(?:ma|pa|mother|father|parents?|son|daughter|child(?:ren)?)", "spouse", "fiancee?", "in-laws?",
    "mom", "mum", "mommy", "mummy", "mother", "dad", "daddy", "father", "sons?", "daughters?", "kids?", "bab(?:y|ies)", "newborns?", "brothers?", "sisters?", "uncles?", "aunts?", "cousins?", "nephews?", "nieces?",
    "husbands?", "wife", "wives", "boyfriends?", "girlfriends?", "roommates?", "flatmates?", "neighbou?rs?", "landlords?", "landlady", "tenants?",
    "(?<!font[- ]|type ?|product )famil(?:y|ies)(?! ?:)", "parenting", "toddlers?", "teenagers?", "daycare", "child ?care", "homework", "school (?:play|run|trip)", "marriage", "married", "weddings?", "honeymoon",
    "(?<!customer |client |working |business |entity )relationships?(?! types? in the (?:database|schema)| tables?| fields?| diagrams?)", "breakup", "split(?:ting)? up", "separat(?:ed|ing) from", "we're separating",
    "mov(?:ed|ing) (?:in|out)", "care home", "not (?:really )?talking",
  ),
  // Somebody in particular is being talked about.
  words("he(?:'s|'d|'ll)?", "she(?:'s|'d|'ll)?", "him", "himself", "hers?", "herself", "his"),
  words(
    "vot(?:e|es|ed|ing)", "which party", "union", "grievances?", "black lives", "government", "president", "mayors?", "liberals?", "conservatives?", "feminis\\w*", "refugees?", "war", "petitions?", "rall(?:y|ies)", "pronouns", "transitioning", "closeted", "hispanic", "latin[oax]s?",
    "african[- ]american", "as an? (?:black|white|asian|indigenous) (?:man|woman|person)",
  ),
  words(
    "lawyers?", "attorneys?", "police", "(?:in|to|the|family|small claims) court", "(?:my|the|a) (?:judge|hearing)", "visas?", "citizenship", "undocumented(?! (?:api|fields?|endpoints?|features?|behaviou?rs?|parameters?|options?|errors?))", "debts?", "loans?",
    "mortgages?", "salar(?:y|ies)", "wages", "paychecks?", "payslips?", "payroll", "tax returns?", "taxman", "irs", "hmrc", "after tax", "owe[sd]?", "overdrafts?", "overdrawn", "maxed out", "my credit cards?", "collections (?:agency|agencies|keeps?|calls?|notice|letter)",
    "(?:pay|the|my|on) rent", "i earn", "i make \\d+", "\\d+ ?k (?:a|per) year", "a raise", "the raise", "lost my job", "the bank (?:refused|rejected|turned)", "laid off", "(?:got|get|getting|was|be|been|being) fired", "unemploy\\w*", "pension", "inherit(?:ed|ance)", "insurance claims?", "victims?",
    "stolen", "blackmail\\w*", "off sick", "sick leave", "maternity", "paternity",
  ),
  words(
    "(?:apt|apartment|flat)\\.? ?#?\\d+[a-z]?", "(?:my|our) (?:home|house|place|flat|apartment)", "p\\.?o\\.? box", "zip ?code", "post ?code", "passports?", "birth ?da(?:y|te)s?", "date of birth", "born(?: on| in)? \\d+", "\\d+ years? old", "maiden name",
    "pass(?:word|code)(?: \\w{1,20}){0,3} is", "my (?:password|passcode|pin)",
  ),
  // A phone number, or a long number nobody explains.
  /(?<!\d)(?:\+?\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?!\d)/,
  /(?<![\d.,])(?:\+\d{1,3} ?|0)\d{2,4}[ -]?\d{3,4}[ -]?\d{3,4}(?!\d)/,
  /(?<!\d)\d{14,19}(?!\d)/,
  /[🤰🤱💊💉🩺🩸⛪🕌🕍🛐⚰]|🏳\uFE0F?(?:🌈|⚧)/u,
];

// ── Work, said plainly ──────────────────────────────────────────────────────

/** A trade that sounds private, and a thing made for it: "a divorce lawyer's landing page", "health insurance logo". */
const TRADE = new RegExp(
  `${START}(?:(?:health(?: ?care)? (?:insurance|food)|church|dental|dentist|medical (?:devices?|supply|equipment)|(?:divorce|immigration|injury|family|criminal|bankruptcy) (?:lawyer|attorney|law firm|law office))(?:'s|s')?` +
    `(?: (?:clinic|company|practice|office|store|shop)(?:'s)?)?|family (?:restaurant|diner|hotel|bakery|cafe|farm|shop|store)(?:'s)?)` +
    ` (?:packaging |web |new )?(logo|branding|brand|landing page|brochure|flyer|poster|banner|menu|signage|sign|business cards?|label|headline|mockup|wireframe|opening|website|web ?site|web ?page|homepage)s?${END}`,
  "giu",
);
/** Words that name what is made, not a place someone looks for: these also stand alone, as a title does. */
const SITE = /^(?:web|home)/i;
const MAKING = words("(?:re)?design(?:ing|ed)?", "mak(?:e|ing)", "build(?:ing)?", "writ(?:e|ing)", "draft(?:ing)?", "creat(?:e|ing)", "draw(?:ing)?", "mock up", "cod(?:e|ing)", "fix(?:ing)?", "update", "updating", "edit(?:ing)?", "translat(?:e|ing)");
/** Theirs, or one everybody in the talk knows: "our church website", "the new church website". */
const SOMEBODYS = /(?:^| )(?:my|our|the|his|her|their|your|this|that)(?: [\p{L}'-]{1,20})?$/iu;
const SEEKING = words("find(?:ing)?", "look(?:ing)?", "search(?:ing)?", "lists?", "compar(?:e|ing)", "recommend\\w*", "near");
const FOR_A_CLIENT = /^,? for (?:a|my|our) (?:new )?(?:client|customer)\b/iu;
const FAMILY_RUN = new RegExp(`${START}family[- ](?:run|owned)${END}`, "giu");

/** "The shop is at 12 Market Street": a place of business, said right before its address. */
const SHOP_ADDRESS = new RegExp(
  `${START}((?:[Ss]hop|[Ss]tore|[Bb]akery|[Cc]afe|[Rr]estaurant|[Oo]ffice|[Ss]tudio|[Vv]enue|[Ww]arehouse|[Ss]howroom|[Hh]otel|[Gg]allery)(?:'s)?(?: address| location)?)[,:]?(?: (?:is|at|on|in|address))*[,:]? ` +
    `${STREET}${END}(?:,? \\p{Lu}\\p{L}{1,30},? [A-Z]{2} \\d{5})?`,
  "gu",
);

/** The text with plain work taken out of the way, so that only the rest is judged as private. */
function withoutTrade(t: string): string {
  return t
    .replace(TRADE, (whole: string, made: string, at: number) => {
      const before = (t.slice(Math.max(0, at - 60), at).split(/[.!?;:]/).pop() ?? "").trim();
      const alone = !before && !SITE.test(made);
      return alone || FOR_A_CLIENT.test(t.slice(at + whole.length, at + whole.length + 24)) || (MAKING.test(before) && !SOMEBODYS.test(before) && !SEEKING.test(before)) ? made : whole;
    })
    .replace(FAMILY_RUN, "small")
    .replace(SHOP_ADDRESS, "$1");
}

/** Recognisably ordinary work. */
const WORK = words(
  "logos?", "brand\\w*", "design\\w*", "web ?sites?", "(?:web ?|landing )?pages?", "apps?", "code", "coding", "software", "bugs?", "api", "database", "repos?", "github", "javascript", "typescript", "python", "css", "html", "buttons?", "gifs?", "quiz(?:zes)?", "headers?", "footers?", "functions?", "slogans?", "print(?:ing|ers?)", "deploy\\w*", "launch\\w*", "plans?", "planning",
  "projects?", "products?", "customers?", "clients?", "sales", "marketing", "campaigns?", "newsletters?", "blog\\w*", "articles?", "headlines?", "copy", "drafts?", "edit(?:s|ing)?", "posters?", "flyers?", "brochures?", "menus?",
  "invoices?", "quotes?", "estimates?", "budgets?", "pric(?:e|es|ing)", "contracts?", "suppliers?", "vendors?", "inventory", "orders?", "shipping", "shops?", "stores?", "baker(?:y|ies)", "cafes?", "restaurants?", "roaster(?:y|ies)", "coffee",
  "kitchens?", "bathrooms?", "remodel\\w*", "renovat\\w*", "roof\\w*", "plumb\\w*", "contractors?", "gardens?", "landscap\\w*", "furniture", "deck", "tiles?", "paint(?:s|ing|ed)?", "wood(?:work\\w*)?",
  "pictures?", "photos?", "images?", "illustrat\\w*", "sketch\\w*", "draw\\w*", "colou?rs?", "fonts?", "layouts?", "icons?", "music", "songs?", "lyrics", "melod\\w*", "podcasts?", "audio", "videos?", "clips?", "animat\\w*", "films?", "scripts?",
  "3d", "models?", "games?", "presentations?", "slides?", "reports?", "spreadsheets?", "documents?", "proposals?", "meetings?", "agenda", "schedules?", "deadlines?", "calendar", "events?", "conference", "workshops?", "courses?", "lessons?",
  "recipes?", "croissants?", "cakes?", "bread", "cook\\w*", "travel", "trips?", "itinerar\\w*", "hotels?", "flights?", "research", "compar\\w*", "analy\\w*", "strateg\\w*", "business\\w*", "compan(?:y|ies)", "startups?", "teams?", "workflows?", "automat\\w*",
  "e-?mails?", "letters?", "translat\\w*", "summar\\w*", "templates?", "prototypes?", "packag\\w*", "labels?", "signs?", "signage", "catalog\\w*", "portfolio", "resumes?", "bees?", "honey", "hives?", "farm\\w*", "tools?", "machines?", "engin\\w*",
);
const WORK_ALONE = new RegExp(`^(?:${WORK.source})$`, "iu");

// ── A life or a job? ────────────────────────────────────────────────────────

const set = (list: string): ReadonlySet<string> => new Set(list.split(" "));

/** The little words English is made of: without enough of them, a longer text is not English we can judge. */
const LITTLE = set(
  "the a an and or but if then so to of in on at by for from with into about as is are was were be been it its this that these those i you we they he she me my your our their them us " +
    "can could will would should do does did have has had not no yes what which who how when where why all some any more make need want please like just up out new one two get " +
    // …and the ones code is made of, so that a pasted piece of code is not another language.
    "const let var return function class import export async await string number true false null undefined else map",
);
/** What "my …" may be about besides the words of WORK. */
const MY_THINGS = set("suggestion suggestions recommendation recommendations advice guess view question questions idea ideas list notes note file files screen computer laptop keyboard browser list lists text texts function functions variable table tables server repo branch build board card cards work's industry market audience brief channel class roadmap");
/** "I'm …" said about the task at hand. */
const DOING = set("sure happy glad sorry ready done able unable using here aware confident");
const SKIP = set("not so just still also now currently really very already always only");
/** "I'm …ing" said about a life. */
const LIVING = set("struggling dying drinking crying seeing dating leaving taking expecting losing failing moving transitioning separating divorcing recovering suffering drowning grieving aging sleeping eating bleeding fasting praying voting");

/** What "I …" and "we …" do about a job, in the plain form of the word. Anything else is about them. */
const JOB_VERBS = set(
  "add adjust agree aim align animate apply arrange ask assume attach base believe bake book bring build buy calculate change charge check choose clean click close code combine compare compile complete confirm connect consider convert copy correct cover create " +
    "crop cut debug decide define delete deliver deploy describe design develop do double download draft draw edit email embed estimate expand expect explain export extend feel fetch figure fill find finish fix focus follow format generate get give go group guess guide handle " +
    "help hire host imagine implement import improve include increase insert install invoice keep know label launch lay learn leave let like list load look love make manage map mark match mean measure mention merge mock move name note notice offer open order organise organize " +
    "outline pack paint paste pick place plan play post prefer prepare present press price print produce propose provide publish push put quote read rebuild receive recommend record redesign redo reduce refactor refine release remove rename render reorder repeat replace " +
    "reply research resize restore restyle return review revise rewrite rework round run save scan schedule search see select sell send separate set share shift ship shorten shoot show simplify sketch skip sort source split start stock stop store structure style suggest " +
    "summarise summarize supply support suppose swap switch take talk test thank think tidy translate trim try turn tweak type understand update upgrade upload use view wait want watch wire wonder work write",
);
const IRREGULAR: Readonly<Record<string, string>> = {
  built: "build", bought: "buy", brought: "bring", chose: "choose", chosen: "choose", did: "do", done: "do", drew: "draw", drawn: "draw", found: "find", gave: "give", given: "give", kept: "keep", knew: "know", laid: "lay", made: "make", meant: "mean",
  put: "put", ran: "run", saw: "see", seen: "see", sent: "send", shot: "shoot", sold: "sell", thought: "think", took: "take", taken: "take", understood: "understand", went: "go", wrote: "write", written: "write", tried: "try", copied: "copy", applied: "apply",
  cutting: "cut", putting: "put", getting: "get", running: "run", setting: "set", planned: "plan", dropped: "drop",
};
const isJobVerb = (w: string): boolean => {
  if (JOB_VERBS.has(w) || IRREGULAR[w] !== undefined) return true;
  const stem = w.replace(/(?:ed|ing)$/, "");
  return stem !== w && (JOB_VERBS.has(stem) || JOB_VERBS.has(stem + "e") || JOB_VERBS.has(stem.slice(0, -1)));
};
/** Words between "I" and what I do. */
const HELPERS = set("can can't cannot could couldn't would wouldn't will won't should shouldn't shall may might must do don't did didn't haven't hadn't to be been just also really still only already actually then now not never always usually often probably maybe even so quickly");
/** "Can I", "we are", "I and": not something I do, or judged elsewhere. */
const ASIDE = set("i we am are were was and or is if in on at the a");
/** Having, needing: about a job when what is had or needed is. */
const HAVING = set("have has had need needed got get want wanted");
const POINTING = set("it this that these those them you one ones more another both everything nothing something anything all help no any some");

/** Is this somebody's life? "my", "I'm", "I …" and "we …" have to be about something that is plainly work. */
function aboutALife(tokens: readonly string[]): boolean {
  const isWork = (w: string | undefined) => w !== undefined && (MY_THINGS.has(w) || WORK_ALONE.test(w));
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i]!;
    if (w === "my") {
      if (!isWork(tokens[i + 1]) && !isWork(tokens[i + 2]) && !isWork(tokens[i + 3])) return true;
    } else if (w === "i'm" || w === "im" || (w === "i" && tokens[i + 1] === "am")) {
      let j = i + (w === "i" ? 2 : 1);
      while (SKIP.has(tokens[j] ?? "")) j++;
      const next = tokens[j] ?? "";
      if (DOING.has(next) || (next.endsWith("ing") && !LIVING.has(next))) continue;
      if ((next === "a" || next === "an") && (isWork(tokens[j + 1]) || isWork(tokens[j + 2]) || isWork(tokens[j + 3]))) continue;
      return true;
    } else if (/^(?:i|we)(?:'(?:ll|d|ve))?$/.test(w)) {
      let j = i + 1;
      while (HELPERS.has(tokens[j] ?? "")) j++;
      let verb = tokens[j];
      if (verb !== undefined && HAVING.has(verb)) {
        const what = tokens[j + 1] ?? "";
        if (what !== "to") {
          if (what && !POINTING.has(what) && !tokens.slice(j + 1, j + 9).some(isWork)) return true;
          continue;
        }
        j += 2;
        while (HELPERS.has(tokens[j] ?? "")) j++;
        verb = tokens[j];
      }
      if (verb !== undefined && /^\p{L}/u.test(verb) && !isJobVerb(verb) && !ASIDE.has(verb)) return true;
    }
  }
  return false;
}

// ── Slips of the finger ─────────────────────────────────────────────────────

const PLAIN_SPELLED =
  "cancer diabetes diabetic depression depressed anxiety bipolar pregnant pregnancy miscarriage diagnosed diagnosis surgery hospital therapist psychiatrist medication prescription symptoms alcoholic " +
  "religion religious christian catholic muslim jewish church divorce divorced custody funeral bankrupt bankruptcy eviction arrested lawsuit immigration election political transgender lesbian";
const PERHAPS_SPELLED = "doctor medicine medical therapy migraines husband girlfriend boyfriend daughter mother father brother sister marriage married wedding lawyer attorney mortgage salary";
/** Real words one letter away from one above. */
const NOT_SLIPS = set(
  "cancel dancer lancer canker muslin christina selection ejection erection electron dedication meditation mediation repression repressed crested medial mister sifter resister rather gather lather farther bother smother " +
    "brothel laughter carriage carried marred harried welding weeding wedging bedding wending wadding layer sawyer other sitter sinter feather diagnose newish canter",
);

/** The same word but for one letter wrong, missing, extra, or two changed places. */
function oneSlip(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const x = a.slice(i, a.length - j);
  const y = b.slice(i, b.length - j);
  return (x.length <= 1 && y.length <= 1) || (x.length === 2 && y.length === 2 && x[0] === y[1] && x[1] === y[0]);
}

function misspelt(tokens: ReadonlySet<string>, spelled: string): boolean {
  const list = spelled.split(" ");
  for (const w of tokens) {
    if (w.length < 5 || w.length > 14 || NOT_SLIPS.has(w)) continue;
    if (list.some((s) => oneSlip(w, s))) return true;
  }
  return false;
}

// ── English? ────────────────────────────────────────────────────────────────

/** One of these is enough: no English text has them by accident. (Accents are already off.) */
const FOREIGN = set(
  "estoy tengo necesito quiero tiene esta embarazada enfermo enferma hijo hija esposo esposa marido madre padre iglesia divorcio medico enfermedad ayuda gracias porque " +
    "estou tenho preciso quero minha meu nao voce gravida doente obrigado " +
    "je suis j'ai avec malade enceinte eglise besoin veux c'est vous nous merci grossesse maladie " +
    "ich meine habe brauche mochte nicht und krank schwanger kirche bitte danke scheidung " +
    "sono voglio bisogno incinta malata malato chiesa grazie " +
    "mijn nodig ziek zwanger niet een " +
    "jestem moja moj potrzebuje chora ciazy benim icin hamileyim hastayim jag och sjuk gravid saya sakit hamil toi buntis",
);
/** Two different ones close together: "die", "de" and "la" are also English words and names. */
const FOREIGN_PAIR = set("el la los las un una mi soy para ik de del en con por que es le les des du et est ma mes mon mari pour une sur der die das mein ein eine ist bin fur zu auf il lo di che mio mia della het van voor da em uma na");

function readsAsEnglish(text: string, tokens: readonly string[]): boolean {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (!letters) return true; // a "2" or a thumbs-up: nothing to judge, and never work on its own
  if (/[^\p{Script=Latin}\P{L}]{2}/u.test(text)) return false; // a word in another script
  let known = 0;
  const near = new Map<string, number>();
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i]!;
    if (FOREIGN.has(w)) return false;
    if (FOREIGN_PAIR.has(w)) {
      near.set(w, i);
      let close = 0;
      for (const at of near.values()) if (i - at <= 6) close++;
      if (close >= 3 || (close === 2 && tokens.length <= 8)) return false;
    }
    if (LITTLE.has(w) || WORK_ALONE.test(w)) known++;
  }
  return tokens.length < 14 || known / tokens.length >= 0.12; // a few words are too few to tell by
}

// ── The two questions ───────────────────────────────────────────────────────

/** One way of writing: no accents, no hidden characters, straight quotes, single spaces. */
function plain(raw: string): string {
  return raw
    .normalize("NFKD").replace(/(?!\uFE0F)\p{M}/gu, "").replace(/[\u200B-\u200F\u2060\uFEFF\u00AD]/g, "")
    .replace(/[\u2018\u2019\u02BC]/g, "'").replace(/[\u2010-\u2015]/g, "-").replace(/\s+/g, " ").trim();
}
const tokensOf = (t: string): string[] => (t.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}']*/gu) ?? []).map((w) => w.replace(/'s?$/, ""));

const isPlain = (rest: string, tokens: ReadonlySet<string>): boolean =>
  PLAIN.some((re) => re.test(rest)) || hasCardNumber(rest) || misspelt(tokens, PLAIN_SPELLED);

/** Does this text plainly name something private? Yes or no, and never which. */
export function namesPrivate(text: unknown): boolean {
  if (typeof text !== "string" || !text) return false;
  const rest = withoutTrade(plain(text.slice(0, SORT_MAX_CHARS)).slice(0, 2 * SORT_MAX_CHARS));
  return isPlain(rest, new Set(tokensOf(rest)));
}

/**
 * Should this whole conversation stay out? Give it every part there is: the title, each message,
 * the words on its board, the text of any paper in it. One private part leaves all of it out, and
 * so does any doubt.
 */
export function leaveOut(parts: readonly unknown[]): boolean {
  let total = 0;
  let work = false;
  for (const p of parts) {
    if (p === null || p === undefined) continue;
    if (typeof p !== "string") return true;
    total += p.length;
    if (total > SORT_MAX_CHARS) return true;
    const t = plain(p);
    if (!t) continue;
    if (t.length > 2 * SORT_MAX_CHARS) return true; // a few rare signs unfold into whole phrases
    const rest = withoutTrade(t);
    const tokens = tokensOf(rest);
    const once = new Set(tokens);
    if (isPlain(rest, once) || PERHAPS.some((re) => re.test(rest)) || misspelt(once, PERHAPS_SPELLED)) return true;
    if (aboutALife(tokens) || !readsAsEnglish(rest, tokens)) return true;
    work ||= WORK.test(t);
  }
  return !work;
}
