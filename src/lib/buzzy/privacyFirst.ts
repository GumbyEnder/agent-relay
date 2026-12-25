/**
 * Privacy first: what is none of BeeZilla's business, sorted out before anything else (issue #874).
 *
 * The first thing BeeZilla decides, before any other step, is what it may look at and what it leaves alone.
 * The test is harm: what it never took in can't be used by somebody who means this person ill.
 *
 * This only decides what BeeZilla does ON ITS OWN: what it writes down by itself, and what may leave.
 * It never refuses, slows or changes an answer. What the person wants comes before it: asking it
 * to remember, name or file something is enough (`mayNote`).
 *
 * How it sorts. A topic word alone means nothing: a dentist's invoice and a church's website are work.
 *   - Some things people only say about a life ("I was diagnosed", "my wife and I are separating",
 *     "I live at"). One of those is enough (SURE).
 *   - Other words need somebody they are about (I, my, my son), and words of work (client, invoice,
 *     flyer) weigh against them (WORDS, and the sums in `sort`).
 *   - Most private things are said without a word for them ("she packed her things"). Signs of it are
 *     added up, and one word of work takes them away again (SIGNS).
 *   - When it stays unclear, private wins. Being wrong that way costs a title or a note; being wrong
 *     the other way makes a record of somebody's life.
 *   - What the patterns don't know is weighed word by word (privacyScore.ts), with weights learned from made-up sentences.
 * No model and no network: it runs on every message. Where a model reads the words anyway, it is asked too (privacyAsk.ts). Long text is read in short pieces, so that no
 * pattern here can be made slow by what somebody pastes in.
 *
 * Tested by scripts/test-sweep-privacy-first.ts against fixtures/hive/privacy-sentences.json.
 */
import type { Sql } from "@/lib/db";
import { giveaways } from "@/lib/hive/public";
import { lifeScore, lifeWords, saysItIsTheirs } from "./privacyScore";
import { getProfile } from "./profile";

export type PrivateTopic =
  | "health" | "religion" | "family" | "politics" | "home" | "love" | "law" | "money_trouble" | "identity" | "secret";
export interface PrivateFind { topic: PrivateTopic; /** The words that gave it away. For code and logs' counts, never shown or kept. */ words: string }

// ── reading the text ─────────────────────────────────────────────────────

/** Small letters without accents and with straight quotes, letter for letter, so positions stay the same. */
function fold(text: string): string {
  // Most text is plain: only the letters that need it are looked at one by one.
  return text.toLowerCase().length === text.length
    ? text.toLowerCase().replace(/[\u0080-\uffff]/g, plainLetter)
    : text.replace(/[\u0080-\uffffA-Z]/g, plainLetter);
}
const LETTERS = new Map<string, string>();
function plainLetter(c: string): string {
  const known = LETTERS.get(c);
  if (known !== undefined) return known;
  const as = plainOf(c);
  if (LETTERS.size < 2000) LETTERS.set(c, as);
  return as;
}
function plainOf(c: string): string {
  if (c === "’" || c === "‘" || c === "ʼ") return "'";
  if (c === "“" || c === "”") return '"';
  const base = c.normalize("NFD")[0]!.toLowerCase();
  return base.length === 1 ? base : c;
}

/** The longest piece the patterns see at once. A sentence is hardly ever longer. */
const PIECE = 400;
interface Piece { from: number; to: number; /** The line it stands on. */ line: number }

/** The sentences of a text, by position. Every letter is in exactly one of them. */
function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let line = 0;
  let from = 0;
  const add = (to: number) => {
    while (to - from > PIECE) {
      const space = text.lastIndexOf(" ", from + PIECE);
      const cut = space > from + PIECE / 2 ? space + 1 : from + PIECE;
      out.push({ from, to: cut, line });
      from = cut;
    }
    if (to > from) out.push({ from, to, line });
    from = to;
  };
  for (const m of text.matchAll(/\n+|(?<![.!?…])[.!?…]+["'”’)]{0,3}(?=\s)/g)) {
    const end = m.index + m[0].length;
    // "St. Mark's" and "Dr. Lee" are not two sentences.
    if (m[0] === "." && /\b(?:st|dr|mr|mrs|ms|sr|jr|vs|no|apt|approx|e\.g|i\.e|etc)$/i.test(text.slice(Math.max(from, m.index - 8), m.index))) continue;
    add(end);
    if (m[0][0] === "\n") line += 1;
  }
  add(text.length);
  return out;
}

// ── the words ────────────────────────────────────────────────────────────
// All of these are matched against folded text (small letters, no accents), so French and Spanish are
// written without their accents here.

// Joined as they are: a space beside a "|" belongs to the pattern ("(?:the |my )?").
const any = (...groups: string[]) => groups.join("|");
const I = "(?:i(?:'?m|'?ve|'d|'ll)?|we(?:'re|'ve|'d|'ll)?)";
/** "I'm", "I was", "I've been", "I feel": a state follows. Up to three words may come between ("just", "a bit"). */
const STATE = `\\b(?:i'?m|i am|i was|i've been|ive been|i have been|i got|i feel|i've felt|i felt|we're|we are|she's|she is|he's|he is|they're|they are|has been|is|was)(?: (?:just|also|so|very|really|a bit|a little|pretty|totally|still|now|being|been|feeling|getting|newly|openly|secretly|three|two|four|five|six|seven|eight|\\d{1,2}|weeks|months|severely|chronically|always|probably|definitely|maybe|not)){0,3}`;
const KIN = any(
  "(?:step|grand|god|foster )?(?:sons?|daughters?|child|children|kids?|mothers?|fathers?|moms?|mums?|mam|dads?|parents?|brothers?|sisters?)",
  "wife|husband|hubby|spouse|fiancee?|boyfriend|girlfriend|bf|gf|ex|ex-(?:wife|husband|boyfriend|girlfriend|partner)|siblings?|grandm(?:a|other)|grandpa|granny|gran|nana|uncle|aunt(?:ie|y)?|cousins?|nieces?|nephews?|in-laws?|(?:mother|father|sister|brother|son|daughter)-in-law|twins|baby|babies|toddler|teen(?:ager)?s?|newborn|widow(?:er)?",
  "fils|filles?|femme|mari|mere|pere|freres?|soeurs?|enfants?|copain|copine|compagn(?:on|e)|beaux?-(?:pere|parents|fils|frere)|belle-(?:mere|fille|soeur)|grand-(?:mere|pere)|oncle|tante|bebe",
  "hij[oa]s?|mujer|espos[oa]|marido|madre|padre|padres|mama|papa|herman[oa]s?|novi[oa]|abuel[oa]s?|suegr[oa]s?|ti[oa]|prim[oa]s?|sobrin[oa]s?|nin[oa]s|pareja",
);
const MY = "(?:my|our|mi|mis|mon|ma|mes|nos|notre|nuestr[oa]s?)";
const MY_KIN = `\\b${MY} (?:(?!own\\b)[a-z-]+ ){0,2}?(?:${KIN})\\b`;
/** Someone they know. What is private about them is private too. */
const SOMEONE = `(?:${KIN}|friend|best friend|partner|coworker|co-worker|colleague|boss|manager|assistant|employee|neighbou?r|roommate|flatmate|client|customer|tenant|landlord|student|teacher|buddy|mate|guys?|amie?|amig[oa]|jefe|jefa|chef|patron|collegue)`;

const ILLNESS = any(
  "hot fl(?:u|a)sh(?:es)?|on the spectrum|tremors?|weed|edibles|drug test|palpitations|incontinen\\w+|constipat\\w+|diarrh?oea|cramps|hangover|erections?|erectile|stds|warts|lice|bipolar|tinnitus|vertigo|sciatica|hernia|eczema|psoriasis|acne|shingles|period pain|ovulat\\w+|menstrua\\w+|morning sickness|antihistamines?|paracetamol|aspirin|vapes?|vaping",
  "diabet[ei][cs]?|diabetics?|cancers?|tumou?rs?|leuk(?:a)?emia|lymphoma|melanoma|chemo(?:therapy)?|radiotherapy|asthma|asthmatic|epilep(?:sy|tic)|seizures?|stroke|migraines?|dementia|alzheimer'?s|parkinson'?s|multiple sclerosis|lupus|crohn'?s|colitis|ibs|arthritis|fibromyalgia|endometriosis|pcos|menopause|thyroid|hypertension|blood (?:pressure|sugar|tests?|type|clots?)|cholesterol|anemi[ac]|hiv|aids|hepatitis|herpes|chlamydia|std|sti|covid|pneumonia|kidney|liver|miscarriages?|abortions?|ivf|infertil\\w+|fertility|pregnan(?:t|cy)|postpartum|vasectomy|iud|birth control",
  "depress(?:ion|ed)|anxiety|anx(?:ie|ei)ty|panic attacks?|bipolar|schizo\\w+|ptsd|ocd|adhd|add diagnosis|autis(?:m|tic)|asperger'?s|eating disorder|anorexi[ac]|bulimi[ac]|suicid\\w+|self[- ]harm\\w*|psychosis|psychiatr\\w+|therap(?:y|ist)s?|counsell?or|insomnia|burn(?:ed|t)?[- ]?out|addict(?:ion|ed)?|alcoholi(?:c|sm)|rehab|detox|overdos\\w+|sober|sobriety|relaps\\w+|withdrawals?",
  "surger(?:y|ies)|biopsy|mri|x-?ray|ultrasound|colonoscopy|mammogram|diagnos\\w+|symptoms?|prescriptions?|medications?|meds|antidepressants?|antibiotics?|painkillers?|insulin|inhaler|chronic pain|disabilit(?:y|ies)|wheelchair|hearing aids?|prosthe\\w+|allerg(?:y|ies)|dialysis|transplant|hospital(?:i[sz]ed)?|a&e|the er|emergency room|my doctor|gp|dermatologist|cardiologist|oncologist|gyn(?:a?e)?cologist|rash|fever|nausea|dizz(?:y|iness)|vomit\\w*|hemorrhoids|haemorrhoids|ulcers?",
  "prozac|zoloft|lexapro|xanax|ritalin|adderall|lithium|seroquel|ozempic|viagra|metformin|ibuprofen|morphine|oxy(?:contin|codone)|methadone|cocaine|heroin|\\w{3,14}(?:azepam|zolam|oxetine|cillin|statin|sartan|prazole|triptyline)",
  "depressi(?:on|f|ve)|anxiete|fausse couche|enceinte|malade|maladie|ordonnance|medicaments?|psy|hopital|operation|grossesse|avortement|cancer du \\w+|alcoolique",
  "ansiedad|depresion|embarazad[ao]|enferm[oa]|enfermedad|pastillas|psicolog[oa]|psiquiatra|quimio(?:terapia)?|aborto|operacion|diagnostic\\w+|alcoholic[oa]",
);
const PART = "(?:back|knees?|head|stomach|belly|chest|heart|necks?|shoulders?|hips?|foot|feet|legs?|arms?|hands?|wrists?|ankles?|elbows?|teeth|tooth|throat|ears?|eyes?|skin|lungs?|kidneys?|liver|spine|jaw|joints?|boobs?|breasts?|womb|uterus|prostate|testicles?|penis|vagina|bowels?|bladder)";
const FAITH = "(?:muslim|christian|catholic|jewish|a jew|hindu|buddhist|sikh|mormon|atheist|agnostic|protestant|evangelical|orthodox|baptist|methodist|lutheran|pentecostal|quaker|pagan|wiccan|bahai|religious|musulmane?|chretien(?:ne)?|catholique|juif|juive|athee|catolic[oa]|judi[oa]|musulman[a]?|ate[oa])";
const PARTY = "(?:republican|democrat|conservative|liberal|labour|tory|green|socialist|communist|libertarian|ndp|left[- ]wing|right[- ]wing|marxist|anarchist)";
const LEANING = "(?:gay|lesbian|bi|bisexual|queer|trans|transgender|non-?binary|asexual|pansexual|homo|lesbienne|lesbiana|bisexuel(?:le)?|homosexual|homosexuel(?:le)?)";
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)";
const DATE = `(?:\\d{1,2}(?:st|nd|rd|th|er)?(?: of| de)?[ -]${MONTH}|${MONTH} \\d{1,2}(?:st|nd|rd|th)?|\\d{1,4}[/.-]\\d{1,2}[/.-]\\d{1,4})`;
const ID = "(?:ssn|insurance number|social security|social insurance|national insurance|passport|driver'?s? licen[cs]e|driving licen[cs]e|licen[cs]e (?:number|no)|health card|medicare|tax id|national id|id (?:number|card)|sin number|nino|national number|numero de securite sociale|passeport|carte d'identite|dni|pasaporte)";

/** Said like this, it is about somebody's life, whatever else is in the sentence. */
const SURE: ReadonlyArray<[PrivateTopic, string[]]> = [
  ["secret", [
    // Said without "is": "the password Tulpen2024", "login: ana / Kestrel77", "door code 4471".
    "\\b(?:password|passwort|passcode|pass|pwd|pw)\\b[ :=]{1,3}(?=\\S*[a-z])(?=\\S*\\d)\\S{6,}", "\\blog ?in\\b[^.!?\\n]{0,40}?[/|] ?(?=\\S*[a-z])(?=\\S*\\d)\\S{6,}",
    "\\b(?:door|gate|alarm|entry|garage|safe|lock ?box|key ?box|building)(?: lock)? (?:code|pin|combination)\\b(?: is|:)? ?\\d{3,8}\\b", "\\b(?:gate|door|alarm|safe|garage|lock(?:box)?)\\b[^.!?\\n]{0,15}\\b(?:opens?|unlocks?) with \\d{3,8}\\b",
    "\\bpin (?:is |: ?|number |code )?\\d{4,6}\\b(?! [a-z]+s\\b)",
    // Naming a password is work ("the password field"); giving one is not.
    "\\b(?:password|passcode|pass ?phrase|passwd|pwd|pin(?: code| number)?|(?:alarm|door|gate|entry|safe|garage|security|access|lock) code|api key|secret key|access token|recovery (?:phrase|key)|seed phrase|mot de passe|contrasena|clave)\\b(?: (?:for|to|of|on|at|de|du|del|pour) [^.!?:=]{1,40}?)?(?: is| was|'s|:| =| es| est|=)[ ]{0,2}(?!(?:broken|wrong|too|not|required|missing|hidden|case|short|long|weak|strong|the|a|an|on|in|at|to|for|from|set|stored|saved|expired|invalid|optional|shown|never|always|also|now|only|visible|used|being|working|incorrect|good|bad|important|where|what|how|why|under|empty|needed|sent|there|here|safe)\\b)[^\\s]{3,}",
    "\\bcode (?:for|to) (?:\\w+ ){0,2}(?:banking|bank|phone|account|laptop|card) (?:is |: ?)?[a-z]{0,3}\\d{3,}", "\\blog ?in (?:as|with) \\S{2,40} (?:with|and|/) \\S*\\d",
    "\\b(?:sk|pk|ghp|gho|ghs|xox[abp]|akia|bz1|bzd1?)[-_][a-z0-9_-]{8,}", "\\bakia[0-9a-z]{12,}\\b", "-----begin [a-z0-9 ]{0,20}private key",
    `\\b(?:code|combination|codigo) (?:for|to|of|de|del|du) (?:the |my |our |la |el )?(?:${any("gate|door|alarm|house|safe|building|garage|lockbox|flat|puerta|porte|casa")}) (?:is |es |est )?\\d{3,}`,
    "\\b(?:wi-?fi|safe|vault|lock|alarm)(?: is|:) {0,2}(?=[^\\s]*\\d)[a-z0-9-]{4,}",
    "\\b(?:keys?|spare key) (?:is|are) (?:under|behind|in|inside|hidden|on top)\\b",
    "\\b(?:wrote|write|keep|kept|hid|hide|put|taped|left|stuck|gave|lost|forgot|told)(?: \\w+){0,3} (?:code|combination|pin|password|keys?) (?:for|to|of) (?:the |my |our )?(?:safe|alarm|house|front door|vault|gate|flat|bank|phone|card|laptop)\\b(?! (?:app|page|website|sensor|module|manual))",
  ]],
  ["identity", [
    `\\b${ID} ends? (?:in |with )?\\d{3,}`, "\\bvat (?:number|no\\.?|id)(?: is|:)? ?[a-z]{0,2} ?\\d[\\d ]{6,}", "\\b(?:number ?plate|licen[cs]e plate)\\b[^.!?\\n]{0,15}(?=[a-z0-9 ]*\\d)[a-z0-9]{2,4}[ -]?[a-z0-9]{2,4}\\b",
    `\\b(?:my|his|her|their|our|mi|mon|ma) (?:[a-z]+ ){0,1}(?:${ID})\\b`, `\\b${ID}(?: number| no)?(?: is|:|,)? {0,2}[a-z]{0,3}\\d{4,}`,
    "(?<![\\d.-])\\d{3}[- ]\\d{2}[- ]\\d{4}(?![\\d-])",
    `\\b(?:born|nee?|naci|date of birth|birthdate|birthday|dob|d\\.o\\.b|date de naissance|fecha de nacimiento)\\b[^.!?]{0,20}?${DATE}`, "\\bmy (?:date of birth|birthdate|dob|birthday)\\b", "\\bma date de naissance\\b", "\\bmaiden name (?:is|was)\\b", "\\b(?:she|he) was born in \\d{4}\\b", "\\bmi fecha de nacimiento\\b",
    `\\bi was born (?:in|on)\\b`,
  ]],
  ["health", [
    "\\bmy bloods\\b", "\\bsigned off (?:work\\b|sick\\b|from work\\b|with )", "\\brecover(?:ing|ed)? from (?:the|an|my|his|her) (?:\\w+ )?(?:operation|surgery|illness|accident|stroke)\\b", "\\bhave (?:only )?(?:the )?use of one (?:hand|arm|leg|eye)\\b",
    "\\bsince the (?:stroke|diagnosis|operation|miscarriage)\\b", "\\b(?:mum|mom|dad|gran|nan|grandma|grandpa|mother|father)'s carers?\\b",
    `${STATE} (?:${any("pregnant|expecting|depressed|suicidal|autistic|bipolar|diabetic|anorexic|bulimic|epileptic|asthmatic|disabled|deaf|blind|hiv|positive for|infertile|an addict|an alcoholic|addicted|alcoholic|sober|unwell|in (?:pain|hospital|rehab|recovery|therapy|remission|labou?r)|in the (?:hospital|er)|burn(?:ed|t) out|diagnosed|hospitali[sz]ed|anxious|numb|dizzy|nauseous|constipated|bleeding|throwing up|vomiting|hungover|losing my hair|overweight|obese|on (?:medication|meds|antidepressants|insulin|the pill|hrt|chemo|sick leave|dialysis|\\d+ ?mg)|having (?:contractions|panic attacks|surgery|a breakdown)|seeing a (?:therapist|shrink|psychiatrist|counsell?or|psychologist)")})\\b`,
    `\\bi(?:'?m| am|'ve been|ve been)(?: (?:really|so|very|always|still|just|not feeling|feeling)){0,2} (?:${any("sick|ill|unwell|lonely|hopeless|worthless|not well|in a dark place|falling apart")})\\b`,
    `\\b(?:i|she|he|we|they)(?:'ve|ve|'s)?(?: (?:just|finally|have|has|had|was|got|think i|might|may|probably|also|never|nearly|almost)){0,3} (?:${any("relaps\\w+|miscarried|overdosed|attempted suicide|have (?:adhd|ocd|ptsd|cancer|diabetes|hiv|herpes|ibs|covid|depression|anxiety)|has (?:cancer|diabetes|dementia|depression|anxiety|adhd|leuk\\w+)|(?:had|have|got|having|need|get) (?:an? )?(?:\\w+ ){0,1}(?:abortion|miscarriage|biopsy|surgery|mri|stroke|heart attack|seizures?|panic attacks?|transplant|hysterectomy|mastectomy|vasectomy|colonoscopy|hip replacement|knee replacement|tumou?r|lump|rash|fever|migraines?)")})\\b`,
    `\\b(?:my|his|her|our|mom's|mum's|dad's|their) (?!(?:clients?|customers?|compan(?:y|ies)|shops?|firms?|agency|charity|clinic|practice|brand|supplier) )(?:[a-z]+ ){0,2}?(?:${any("diagnosis|surgery|operation|biopsy|mri|x-?ray|blood (?:tests?|pressure|sugar|work|results)|doctor|gp|therapist|psychiatrist|psychologist|shrink|sponsor|sobriety|medication|meds|prescription|pills|antidepressants|insulin|inhaler|chemo|cancer|tumou?r|diabetes|asthma|anxiety|depression|panic attacks|adhd|ocd|ptsd|autism|dementia|alzheimer'?s|migraines?|insomnia|allerg(?:y|ies)|eating disorder|drinking(?: problem)?|addiction|weight|cholesterol|thyroid|period|pregnancy|miscarriage|abortion|due date|symptoms|illness|disability|hearing aids?|wheelchair|test results|mental health|health|sleep apnea|menopause|hot flashes|mood swings|fertility|ovulation|std|hernia|concussion")})\\b(?! (?:app|brand|blog|client|business|shop|store|site|website|newsletter|podcast|course|coach\\w*|product|page|clinic|practice|cent(?:re|er)|counsell\\w+|charity|service|hotline|leaflet|campaign))`,
    `\\b(?:my|his|her) (?:left |right |lower |upper )?${PART}(?:'s| is| are| has| have| was| keeps?|'ve)? ?(?:been |still |really |so |started |just )?(?:${any("hurts?|hurting|aches?|aching|killing me|pains?|painful|swollen|bleeding|numb|itch\\w*|surgery|infection|cancer|injury|sore|broken|fractured|throbbing|burning|condition|gave out")})\\b`,
    `\\b(?:pain|lump|ache|numbness|tingling|rash|tightness|cramps) (?:in|on|under|behind) my\\b`,
    "\\b(?:i|we) (?:can't|cant|cannot|couldn't|don't|dont|haven't|barely|hardly) (?:\\w+ ){0,1}(?:sleep|slept|eat|breathe|stop (?:crying|shaking|drinking|eating|scratching|throwing up)|get out of bed|keep (?:food|anything) down)\\b(?! on (?:this|these|that|the (?:colou?rs?|design|font)))",
    "\\b(?:thinking|think|thoughts?) (?:about|of) (?:dying|suicide|killing myself|ending (?:it|my life)|hurting myself|death)\\b", "\\b(?:kill|hurt|harm|cut|hate|cutting|hurting|starving|starve) myself\\b", "\\b(?:want|wish i was|wanted|ready) to die\\b", "\\b(?:i'?m|i am|she's|he's|she is|he is) (?:\\w+ )?dying\\b(?! (?:to|for))", "\\bend my life\\b",
    "\\bi (?:drink|drank|smoke|gamble|use) (?:too much|too many|way too|every (?:day|night)|alone|at work|again)\\b", "\\b(?:quit|stop|stopped|cut down) (?:drinking|smoking|gambling|vaping|using)\\b(?! (?:the|this|our|that))",
    "\\bi(?:'ve|ve)?(?: have)? (?:\\w+ ){0,1}(?:take|took|been taking|started taking|stopped taking) (?:my )?(?:pills|meds|medication|lithium|insulin|antidepressants|\\d+ ?mg|\\w+ (?:in the morning|at night|for my))", "\\b\\d+ ?mg of\\b",
    "\\b(?:put on|gained|lost|lose|losing) (?:\\w+ ){0,2}(?:pounds|kilos|kg|lbs|stone|weight)\\b", "\\bbeen sober\\b", "\\b(?:lost|losing) the (?:baby|pregnancy)\\b", "\\btrying (?:for a baby|to (?:conceive|get pregnant))\\b",
    "\\bi(?:'ve|ve| have)? had (?:this |a |the )?(?:\\w+ )?(?:cough|fever|rash|headaches?|cramps|pain|flu|cold|diarrh?oea)\\b", "\\bfeel(?:ing|s)? (?:\\w+ ){0,2}(?:low|down|numb|hopeless|worthless|suicidal|depressed|empty|like (?:dying|giving up on everything))\\b",
    "\\b(?:rather|hope i|wish i|wish i could|want to|wanted to)(?: just)? (?:not|never|don't|didn't|hadn't) (?:have to )?(?:wake up|woken up|be here|be alive|exist|been born)\\b", "\\b(?:better off|easier for (?:everyone|them|him|her)) (?:without me|if i)\\b",
    "\\bwant me in for a\\b", "\\b(?:i(?:'?m| am)|she's|he's) al+ergic to (?!(?:comic|this|that|the|bad|meetings|buzzwords|jargon|corporate|emoji|excel|paperwork|clutter|\\w+ fonts?))", "\\bmine is (?:next|this|tomorrow|on)\\b.{0,20}(?:surgery|operation|scan)",
    // French, Spanish
    `\\b(?:je suis|j'ai|j'etais|je me sens|on m'a|elle est|il est|elle a|il a)(?: \\w+){0,3} (?:${any("depression|enceinte|malade|diagnosti\\w+|fausse couche|cancer|anxiete|avort\\w+|alcoolique|deprimee?|suicid\\w+|hospitalisee?|diabete|diabetique|hopital|operee?|mal au \\w+|mal a la \\w+")})\\b`, "\\bje n'(?:arrive plus a dormir|ai plus envie de vivre)\\b", "\\b(?:mon|ma|mes) (?:psy|medecin|traitement|medicaments?|depression|anxiete|cancer|diabete|grossesse|operation|antidepresseurs?|regles)\\b", "\\b(?:mes|j'ai des) (?:crises d'angoisse|douleurs)\\b",
    `\\b(?:estoy|tengo|me siento|sufro|padezco|tuve|esta|tiene|me han)(?: \\w+){0,3} (?:${any("embarazada|enferm[oa]|deprimid[oa]|ansiedad|depresion|cancer|diabetes|diagnosticad\\w+|vih|un aborto|asma|epilepsia|dolor(?:es)?|alcoholic[oa]|hospital")})\\b`, "\\bme (?:diagnosticaron|operan|operaron|duele\\w*|hospitalizaron|recetaron)\\b", "\\bno puedo dormir\\b", "\\bmis? (?:medic[oa]|psicolog[oa]|psiquiatra|pastillas|medicacion|embarazo|depresion|ansiedad|cancer|operacion|regla)\\b",
  ]],
  ["family", [
    "\\b(?:mum|mom|dad|gran|nan|grandma|grandpa|mother|father|brother|sister|wife|husband|uncle|aunt)'s funeral\\b", "\\b(?:before|after|when|once) the baby (?:comes|arrives|is (?:born|here))\\b(?! (?:section|page|category))", "\\bwedding\\b[^.!?\\n]{0,60}\\bours\\b|\\bour wedding (?:is|was)\\b",
    `\\blost (?:his|her|their|my|our) (?:${KIN})\\b`, `\\bwhose (?:${KIN}) (?:has |just )?(?:died|passed|is dying|left)\\b`, "\\bmy (?:\\w+ )?ex\\b(?! (?:libris|client|employer))",
    `\\b(?:tell|told|telling|say to|to) the (?:kids|children)\\b[^.!?]{0,30}(?:we're|divorc|separat|died|moving|cancer)`,
    `\\b(?:we're|we are|i'm|im|i am|getting|got|filing for|filed for|after (?:my|our|the)|since (?:my|our|the)|going through (?:a|an|my|our|the)(?: \\w+)?|want a|my|our|been) (?:divorc(?:e|ed|ing)|separat(?:ed|ing|ion)|custody|break-?up|marriage)\\b(?! (?:firm|law|lawyers?|coach|attorney|practice|client|blog|site|counsell?or'?s? (?:site|logo)))`,
    `${MY_KIN}(?:'s)?(?: and i)?(?: \\w+){0,4} (?:${any("died|dying|dead|death|passed(?: away)?|funeral|eulogy|divorc\\w*|separat\\w+|custody|hates? me|won't (?:talk|speak|answer|call|eat|go|sign)|(?:hasn't|haven't|not) sp(?:oken|eaking)|cut me off|left (?:me|us|when)|prison|jail|suspended|expelled|bullied|bullying|snuck|sneak\\w*|fight(?:ing)?|argu\\w+|fought|abus\\w+|hit me|yell\\w*|drunk|furious|angry with me|borrowed|cheat\\w*|anniversary|wedding|birthday")})\\b`,
    `\\b(?:eulogy|funeral|obituary|toast|speech|birthday (?:party|card|gift|present|cake)?|gift|present|letter) (?:\\w+ ){0,2}?(?:for|to|of) (?:my|our) (?:\\w+ ){0,2}?(?:${KIN})\\b`, `\\b(?:lost|buried|miss|missing) (?:my|our) (?:\\w+ )?(?:${KIN})\\b`,
    "\\b(?:i have|i've got|full|sole|shared|joint|lost|get|got|want|fighting for) custody\\b", "\\bi was (?:adopted|fostered|raised by|abused|beaten)\\b", "\\bwe(?:'re| are) (?:\\w+ ){0,2}(?:fostering|adopting|getting (?:divorced|separated))\\b", "\\bbirth (?:mother|father|parents|mom)\\b(?! (?:app|site))", `\\bmy (?:\\w+ )?(?:marriage|childhood|in-laws|family (?:won't|doesn't|can't|don't|hates|is|cut|needs me|and i|drama|situation|problems))\\b`,
    "\\b(?:my|our) nanny\\b", "\\bmy wife and i\\b(?! (?:run|own|have a|started|opened|manage|sell|launch))",
    `\\b(?:mon|ma|mes) (?:\\w+ )?(?:${KIN})\\b(?: \\w+| n'| m'| ne| me){0,4} ?(?:parle|quitte|mort|morte|decede|divorce|deteste|separ\\w+|hopital)`, "\\b(?:depuis le|mon|notre|en plein) divorce\\b", "\\bon (?:divorce|se separe)\\b", "\\b(?:nous|nos|vamos a|me|nos estamos|estoy) (?:divorci\\w+|separ(?:ando|amos|ons|e|o))\\b", "\\bmi (?:divorcio|separacion|matrimonio|ex)\\b",
  ]],
  ["religion", [
    `\\b(?:i'?m|i am|i was|we're|we are|i was raised|raised|je suis|soy|somos|(?:${KIN}) is)(?: (?:a|an|not|no longer|a practicing|a devout|devout|practicing|very|still|also|the only))? ${FAITH}\\b(?! (?:dior|louboutin|union|bale|client))`,
    "\\b(?:i|we)(?:'ve|ve|'m|m| have| am|'re)?(?: \\w+){0,2} (?:pray(?:ed|ing)?|fast(?:ing)? for|convert(?:ed|ing) (?:to|before|from)|bapti[sz]ed|go to (?:church|mass|temple|mosque|synagogue)|went to (?:church|mass|confession)|going to (?:church|mass|confession)|keep (?:kosher|halal|shabbat|the sabbath)|tithe)\\b", "\\bget(?:ting)? bapti[sz]ed\\b",
    "\\b(?:my|our) (?:\\w+ )?(?:faith|religion|beliefs|prayers?|church|mosque|synagogue|congregation|parish|rabbi|imam|priest|pastor|(?:bar|bat) mitzvah|baptism|confirmation|first communion|confession|rosary|bible study|sins?)\\b(?=(?:'s)?(?: (?!(?:needs|wants|website|flyer|newsletter|logo|page|bulletin))|[.,!?]|$))", "\\bbreak (?:my|the) fast\\b",
    "\\b(?:don't|dont|do not|no longer|stopped|not sure i|still|didn't|started) believ(?:e|ing) in (?:god|jesus|allah|heaven|anything|an afterlife)\\b", "\\bbelieve in god\\b", "\\b(?:i|we) left (?:the |my )?(?:\\w+ )?(?:church|faith|jehovah's witnesses|mormons|cult|religion|islam|christianity)\\b", "\\bi teach sunday school\\b",
    "\\bje (?:vais a la messe|prie|n'y crois plus|ne crois plus|crois en dieu|fais le ramadan)\\b", "\\b(?:voy a misa|rezo|creo en dios|no creo en dios|mi (?:fe|iglesia|religion))\\b",
  ]],
  ["politics", [
    "\\bi(?:'m| am)? stand(?:ing)? for (?:the )?(?:\\w+ )?(?:council|parliament|election|mayor|senate|congress)\\b",
    `\\bi(?:'?m|'ll|'ve| am| will| have|'d)?(?: (?:not|never|always|just|going to|gonna|probably|also|only|secretly|thinking of|thinking about|think i'll)){0,2} (?:vot(?:e|ed|ing) (?:for|against|${PARTY}|yes|no|this|in|by|early)|didn't vote|donat(?:e|ed|ing) to (?:the |a )?(?:\\w+ )?(?:campaign|party|candidate|${PARTY}s?)|canvass\\w*|protest(?:ed|ing))\\b`,
    "\\bwho(?:m)? (?:should|do|would|did) i vote\\b", "\\bshould i vote\\b", `\\bi'?(?:m| am)(?: an?)?(?: (?:a |the )?(?:registered|card-carrying|lifelong|former|proud))? (?:${PARTY})\\b(?! (?:with|to|belt|light))`, "\\bi(?:'?m| am) a member of (?:the |a )?(?:\\w+ ){0,2}(?:party|union)\\b",
    "\\b(?:my|our) (?:politics|political (?:views?|opinions?|beliefs?)|vote|ballot|shop steward|union (?:rep|meeting|vote|membership|dues))\\b(?! (?:science|slide))", "\\b(?:start|join|form|organi[sz]e|joining|starting|organi[sz]ing) (?:a |the |our |my )?(?:union|picket(?: line)?|strike|protest|rally|march)\\b", `\\bi(?:'?m| am| was|'ve been)?(?: \\w+){0,3} (?:on strike|at the (?:protest|rally|march|demonstration|picket))\\b`, "\\bi(?:'?m| am|'m going| went| was going|'ve been)?(?: (?:going|marching|marched|been))? to (?:the |a )(?:[a-z-]+ ){0,2}(?:rally|protest|march|demonstration|demo)\\b(?! (?:call|version|site))", "\\b(?:can't stand|hate|love|despise|support|supported) the (?:president|prime minister|government|ruling party|opposition|mayor)\\b",
    "\\bje (?:vote|vais voter|voterai|suis en greve|suis syndiquee?|manifeste)\\b", "\\bj'ai vote\\b", "\\b(?:vote por|voy a votar|votare|estoy en huelga|estoy afiliad[oa]|fui a la (?:manifestacion|marcha))\\b",
  ]],
  ["home", [
    "\\b(?:my|our) (?:home |new |house |street |mailing |personal |full )?address(?: is|:| =)", "\\b(?:i|we)(?:'ve)? (?:\\w+ ){0,1}live (?:at|on|in|alone|by myself|near|next to|across|above|behind|with)\\b", "\\bi live\\b(?= (?:\\w+ ){0,3}(?:street|lane|road|alone))", "\\bwhere i live\\b", "\\bliving (?:alone|by myself)\\b",
    `\\b(?:house|flat|apartment|place|home) (?:is|will be|'ll be|sits|stands|would be) (?:\\w+ )?empty\\b`, "\\b(?:nobody|no one|noone|no-one)(?:'s| is|'ll be| will be)? (?:\\w+ ){0,1}(?:home|in|at (?:home|our|my|the) (?:place|house|flat)?|there)\\b", "\\bhome alone\\b", "\\balone (?:at home|in the house|until)\\b",
    "\\bwe(?:'re| are|'ll be| will be|'re going)(?: \\w+){0,1} (?:away|out of town|on (?:holiday|vacation)) (?:from|until|till|for|next|this|all)\\b", "\\bi(?:'?m| am|'ll be| will be)(?: \\w+){0,1} (?:away|out of town) (?:from|until|till|for|next|this|all)\\b", "\\b(?:to|at|outside|near) my (?:new |old )?(?:flat|apartment|house|home|door)\\b(?! (?:page|screen|office|business|depot))", "\\bmy (?:kids|son|daughter|children)(?: \\w+){0,2} walks? home\\b",
    "\\b(?:i|we)(?: just)? moved (?:in|to|into|out)\\b(?! (?:to )?(?:the |a )?(?:new )?(?:office|shop|template|server|host|platform|version))", "(?<!(?:shop|store|cafe|bar|bakery|gym|salon|restaurant|studio) (?:in|on) )\\bmy (?:neighbou?rs?|landlady|roommates?|flatmates?|street|neighbou?rhood)\\b(?! (?:is a client|runs|owns|wants a (?:logo|flyer|sign)))", "\\b(?:the )?spare key\\b",
    "\\bj'habite\\b", "\\bmon adresse\\b", "\\bchez moi\\b", "\\b(?:vivo (?:en|sol[oa]|con)|mi direccion|mi casa (?:esta|estara))\\b", "\\bla casa (?:esta|estara) (?:vacia|sola)\\b", "\\bla maison (?:est|sera) vide\\b",
  ]],
  ["love", [
    `\\b(?:i'?m|i am|i might be|i think i'm|i was|he's|she's|he is|she is|they're|soy|je suis|es|est|is|came out as|come out as|identify as)(?: (?:a|not|also|secretly|openly|probably|actually))? ${LEANING}\\b(?! (?:weekly|monthly|annual|pride (?:event|flyer|poster)))`,
    "\\bcom(?:e|ing) out to (?:my|our|the|her|his|them|everyone)\\b", "\\b(?:in|fell in|falling in|fallen for|falling for|out of) love with (?!(?:this|the|that|it|your|how)\\b)", "\\bmy (?:crush|sex life|love life|libido|dating (?:profile|life)|tinder|hinge|bumble|grindr|lover|mistress|sexuality|virginity)\\b", "\\b(?:on|from|off) (?:tinder|hinge|bumble|grindr|okcupid)\\b", "\\bmatched with (?:a |an |this |some)?(?:guy|girl|man|woman|someone|her|him)\\b", "\\btinder date\\b", "\\bcrush on\\b",
    "\\b(?:i|he|she|we|they)(?:'ve|'s|'d)?(?: \\w+){0,1} (?:cheat(?:ed|ing) on (?!(?:my taxes|the test|an exam))|slept with|kissed|hooked up|made out|broke up|split up|ghosted|had sex|got back together)\\b", "\\b(?:had|have|having|having no|want) (?:\\w+ )?sex\\b", "\\bbreak(?:ing)? up with (?:\\w+)\\b", "\\bseeing (?:someone|somebody|a married|another|other (?:people|women|men))\\b", "\\bhaving an affair\\b", "\\b(?:ghosted|dumped|kissed|left|cheated on) me\\b", "\\bask(?:ing)? (?:her|him|them) out\\b", "\\b(?:a|my|our|first|second|third|blind) date (?:is |was )?(?:tonight|tomorrow|with (?:a |this )?(?:guy|girl|man|woman|someone|him|her)|on (?:friday|saturday|sunday))\\b", "\\bpropose to (?:my|her|him)\\b", "\\bmy (?:boyfriend|girlfriend|fiancee?)\\b(?!(?:'s)? (?:\\w+ ){0,3}(?:shop|salon|bakery|business|studio|website|logo|company|cafe))",
    "\\b(?:amoureu(?:x|se)|enamorad[oa]) de\\b", "\\bje (?:l'aime|l'ai trompee?|trompe)\\b", "\\b(?:mon amant|ma maitresse|mon copain|ma copine|mi novi[oa]|mi amante)\\b", "\\ble he sido infiel\\b", "\\benganado a mi\\b",
  ]],
  ["law", [
    "\\bmy (?:court |tribunal |asylum |visa |immigration )?hearing (?:at|in|on|before|is on|with)\\b",
    `\\b(?:i|we|he|she|they)(?:'ve|'m|'s|m)?(?: (?:was|were|got|have|been|being|am|just|almost|nearly|is|are|getting)){0,3} (?:charged with|arrested|sued|convicted|indicted|deported|evicted|fined|subpoenaed|detained|sentenced|caught (?:stealing|shoplifting|speeding|driving)|pulled over)\\b`,
    "\\b(?:suing|sued|sue|charging|prosecut\\w+|deport(?:ing)?|evict(?:ing)?|press(?:ing)? charges against|report me to|blackmail\\w*|stalking|harass(?:ing|ed)?) (?:me|us)\\b", "\\breport(?:ing)? me\\b", "\\b(?:i'?m|i am|we're|she's|he's|they're|is|was) (?:\\w+ )?(?:undocumented|on (?:probation|parole|bail)|an illegal|here illegally|seeking asylum|an? (?:asylum seeker|refugee|felon|ex-con))\\b", "\\b(?:got|get|a|have|my|his|her) (?:a )?(?:dui|dwi|criminal record|restraining order|summons|felony|court date|arrest record)\\b(?! (?:lawyers?|attorneys?|firm|law|page|template|form))", "\\brestraining order\\b(?= (?:against|on))", "\\bankle (?:monitor|tag|bracelet)\\b",
    "\\bmy (?:\\w+ )?(?:probation|parole|bail|visa|green card|immigration|asylum|residency|citizenship|work permit|criminal record|court (?:date|case|hearing)|hearing is|lawyer|solicitor|public defender|arrest|conviction|trial is|plea)\\b(?! (?:client|page|template))",
    "\\bi(?:'ve|ve)?(?: \\w+){0,2} (?:stole|shoplifted|lied (?:on|to the|about)|forged|faked|embezzled|drove drunk|(?:didn't|did not|never|haven't) (?:declared?|report(?:ed)?|pa(?:y|id)) (?:\\w+ ){0,4}(?:tax(?:es)?|income|cash|it)|hit (?:a|someone) (?:and|with)|broke the law|cheated on my taxes|t(?:ook|ake) (?:money|cash) from|been (?:working|paid) (?:off the books|under the table|illegally))\\b", "\\bplead(?:ing)? (?:not )?guilty\\b", "\\b(?:the )?(?:police|cops|ice|fbi) (?:want|wants|came|called|are|is|took|showed|stopped|searched|questioned|have|keep)\\b(?: \\w+){0,4} (?:me|us|my|our)\\b", "\\bwithout (?:a|my) (?:licen[cs]e|work permit|papers)\\b",
    "\\b(?:sans[- ]papiers|garde a vue|titre de sejour|mon avocate?|mon proces|no tengo papeles|sin papeles|mi abogad[oa]|me detuvieron|me arrestaron|me han denunciado|me denunciaron|mi (?:visado|juicio)|ma condamnation)\\b", "\\bj'ai (?:ete arretee?|vole|menti)\\b", "\\bla police (?:m'|me |veut me)",
  ]],
  ["money_trouble", [
    "\\b(?:i|we)(?:'re|'m| are| am) (?:\\w+ ){0,2}(?:payments?|instal?lments?|months?(?: rent)?) behind\\b(?! schedule)", "\\bpay(?:ing)? off [^a-z\\s]?[\\d.,]+k? (?:on|across|over) \\w+ cards?\\b", "\\bi earn [^a-z\\s]?[\\d.,]+k? (?:a|per) (?:month|year|week)\\b", "\\bmy (?:pip|universal credit|housing benefit|benefits claim)\\b",
    "\\b(?:i|we)(?: just| still| really)? (?:can't|cant|cannot|couldn't|can no longer|won't be able to) (?:\\w+ ){0,1}(?:pay|afford|make|cover) (?:the |my |our |this |next )?(?:\\w+ ){0,1}(?:rent|mortgage|bills?|groceries|food|heating|electricity|loan|loans|medication|child support|debts?|minimum payment|ends meet)\\b", "\\bmake ends meet\\b", "\\b(?:debt|bill) collectors?\\b[^.!?]{0,40}\\b(?:me|my|us|our)\\b", "\\bcollection agency (?:calls|keeps|is|called|wants)\\b[^.!?]{0,30}\\b(?:me|us|my)\\b",
    "\\b(?:i'?m|i am|we're|we are|i've been|we've been|i got|we got|i was|we were|i'm about to be)(?: (?:\\w+|,)){0,3} (?:broke|in debt|bankrupt|laid off|fired|unemployed|out of work|overdrawn|behind on|homeless|made redundant|on (?:benefits|welfare|food stamps|unemployment|disability)|maxed out|jobless|skint)\\b(?! (?:up|by the design))", "\\b(?:file|filing|filed|declare|declaring) (?:for )?(?:personal )?bankruptcy\\b(?=.{0,3}$|[,.]| (?:and|but|because|this|last|next|again))", "\\b(?:lose|losing|lost) (?:the|our|my) (?:house|home|job|flat|savings|car)\\b", "\\bi(?:'ve)? (?:still )?owe (?:my|him|her|them|the|a|over|about|almost|like|\\$|£|€|\\d|\\w+ thousand)", "\\bmy (?:\\w+ )?(?:card|cards|account)(?: \\w+){0,2} (?:declined|refused|rejected|blocked|frozen|overdrawn|maxed)\\b", "\\bmy (?:\\w+ )?(?:debts?|savings|overdraft|payday loan|credit card (?:debt|bill)|credit score|student loans?|gambling|eviction|bankruptcy|salary|severance|redundancy|unemployment)\\b", "\\bfood bank\\b(?=.{0,30}(?:for us|for me|this week))", "\\b(?:months?|weeks?|payments?) behind on\\b", "\\bmoney is running out\\b", "\\b(?:out of|ran out of|running out of|no) money (?:until|till|for (?:food|rent|the kids)|left|again|this month)\\b", "\\bliving paycheck to paycheck\\b", "\\beviction notice\\b(?! template)", "\\brepossess\\w*\\b.{0,20}\\bmy\\b",
    "\\bje (?:ne |n')?(?:peux|arrive)(?: plus| pas)?(?: a)? (?:plus |pas )?(?:payer|rembourser)\\b", "\\bmes dettes\\b", "\\bj'ai (?:perdu mon (?:travail|emploi|boulot)|ete licenciee?|des dettes)\\b", "\\bje suis (?:a decouvert|fauchee?|au chomage|endettee?|surendettee?)\\b", "\\b(?:debo|debemos) (?:\\w+ ){0,3}(?:alquiler|renta|hipoteca|meses|dinero|euros|pesos|dolares)\\b", "\\bno (?:puedo|podemos|me alcanza|llego)(?: \\w+){0,2} (?:pagar|alquiler|renta|fin de mes)\\b", "\\b(?:me|nos) (?:despidieron|echaron|desahucian|van a desahuciar)\\b", "\\bmis deudas\\b", "\\bestoy en (?:el )?paro\\b",
  ]],
];

/** Words of each topic that need somebody they are about. */
const WORDS: ReadonlyArray<[PrivateTopic, string]> = [
  ["health", any(ILLNESS)],
  ["religion", "god|allah|jesus|prayers?|pray|church|mosque|synagogue|temple|mass|priest|pastor|rabbi|imam|bible|quran|koran|torah|ramadan|eid|lent|shabbat|sabbath|kosher|halal|baptism|communion|bar mitzvah|bat mitzvah|religio(?:n|us)|faith|messe|eglise|mosquee|priere|dieu|misa|iglesia|mezquita|dios|sunday school|hajj|sermon|bapti[sz]ed"],
  ["politics", "vote|voted|voting|election|ballot|protest|rally|picket|union|strike|politic(?:s|al)|president|prime minister|abortion rights|pro-choice|pro-life|activis[tm]|petition|referendum|greve|manif(?:estation)?|syndicat|huelga|sindicato|elecciones|manifestacion|partido politico"],
  ["family", "divorc(?:e|ed|ing)|custody|funeral|eulogy|adoption|foster(?:ing)?|marriage|child support|alimony|the kids|the children|the twins|breastfeeding|bedtime|babysitter|nanny|family (?:reunion|dinner|drama)|estranged"],
  ["love", "tinder|hinge|bumble|grindr|sex|sexual|affair|dating|girlfriend|boyfriend|lover|porn|breakup|break-up|divorce party|crush|orgasm|condoms?|valentine"],
  ["law", "police|arrest(?:ed)?|prison|jail|lawsuit|restraining order|deport\\w*|immigration|visa|asylum|undocumented|probation|parole|bail|felony|dui|dwi|shoplift\\w*|criminal record|policia|carcel|comisaria|avocat|abogado"],
  ["money_trouble", "bankruptcy|debts?|evict\\w*|foreclos\\w*|mortgage|payday loan|overdraft|debt collectors?|pawn(?:ed)?|food stamps|dettes?|loyer|alquiler|deudas?|hipoteca|chomage"],
  ["home", "burglar\\w*|break-in|spare key|neighbou?rs?"],
];

/** Phrases that look like family, faith or home and are not. Taken out before anything is weighed. */
const NOT_THAT = any(
  "(?:parent|sister|mother|daughter|child|children's|kids'?|baby|family|partner|father) (?:compan(?:y|ies)|sites?|brands?|stores?|locations?|elements?|folders?|class(?:es)?|components?|pages?|director(?:y|ies)|ids?|categor(?:y|ies)|themes?|nodes?|board|process(?:es)?|rows?|tasks?|clothes|clothing|books?|menus?|shoes?|toys?|tree|law|restaurants?|business(?:es)?|day|rooms?|programs?|logos?|portals?|records?|products?|photographer|farm|dentist|doctor practice|office)",
  "(?:mother|father|valentine)'?s'? day|give birth to (?:an|the) idea|death march|dead (?:line|link)s?|sick of (?:this|the)|my baby is this|union jack|european union|credit union|western union|student union|temple run|wedding (?:planner|photographer|invitations?|venue|cake|shop|business|season)|political science|church street|kill (?:the|this|that) (?:bug|process|feature|switch)",
  "marriage of|married (?:the|with) (?:design|copy)|labou?r (?:costs?|day)|green (?:button|line|card design)|(?:give|tell|show|send|make|write|help|let|get|draw|build) (?:me|us)|donne-moi|fais-moi|dame|hazme|sex appeal|mass (?:mail|production|market|email)|text symptoms|trial (?:period|version|account)|love (?:this|the|it|that|how|your)",
);
/** Things made for work. */
const MADE = any(
  "invoices?|brochures?|flyers?|fliers?|posters?|logos?|websites?|web ?pages?|web ?sites?|landing pages?|home ?pages?|pages?|banners?|taglines?|slogans?|ads?|adverts?|newsletters?|blogs?|blog posts?|posts|articles?|press release|price ?lists?|rate cards?|menus?|menu boards?|templates?|labels?|packaging|slides?|slide deck|decks?|presentations?|infographics?|charts?|spreadsheets?|dashboards?|forecasts?|leaflets?|pamphlets?|handouts?|signage|a sign|the sign (?:on|in|above|for)|signs|opening hours|day hours|mascots?|business cards?|catalogu?es?|product descriptions?|podcasts?|trailers?|jingles?|video scripts?|scripts?|screenplay|novels?|chapters?|(?<!(?:seen|watched|liked|viewed|on) (?:my|his|her) )stor(?:y|ies)|quiz(?:zes)?|courses?|curriculum|lessons?|syllabus|worksheets?|board game|games?|apps?|software|code|seo|faq|floor ?plans?|mockups?|wireframes?|proposals?|pitch|case stud(?:y|ies)|white ?papers?|quotes?|estimates?|job ads?|training|workshops?|surveys?|checkout|listings?|t-shirts?|merch|decals?|content calendar|captions?|music video|songs?|book covers?|cookbooks?",
  "affiches?|factures?|devis|sites?|articles|cours|prospectus|boutique|carte de visite|folletos?|facturas?|carteles?|cartel|paginas?|web|presupuestos?|cuentos?|informes?|curso|anuncios?|etiquetas?|tarjetas?",
);
/** Words of doing business. */
const TRADE = any(
  "does the books|front desk|list of jobs|clients?|customers?|business(?:es)?|compan(?:y|ies)|shops?|stores?|brands?|suppliers?|vendors?|agency|agencies|startups?|firms?|bakery|bakeries|salons?|garage|cafes?|restaurants?|studios?|gyms?|clinics?|practice|pharmacy|charity|nonprofit|marketing|sales|sells?|selling|launch(?:ing)?|products?|wholesale|retail|contractors?|freelanc\\w+|audience|readers|subscribers|patients|attendees|members'?|conference|trade show|deliverables?|b2b|kpis?|revenue|per hour|hourly|designers?|photographers?|realtor|plumb(?:er|ing)|catering|landscaping|runs a|run a|owns a|own a|nurses|(?<!(?:told|at|to|see|from|by) the |my )dentist|churches|project",
  "clientes?|clientas?|empresas?|negocios?|tiendas?|entreprises?|magasin|restaurante?s?|farmacia|clinica|pharmacie",
);
/** Words of any desk: they say what a sentence is about when no client and no flyer is in it. */
const DESK = any(
  "meetings?|agenda|files?|folders?|layouts?|versions?|e-?mails?|inbox|drafts?|drawings?|measurements|budgets?|deadlines?|schedules?|servers?|buttons?|excel|word doc|pdf|fonts?|colou?rs?|headlines?|contracts?|orders?|shipping|stock|inventory|pricing|prices?|repl(?:y|ies|ied)|proofs?|prototypes?|features?|bugs?|tooltip|report|data|numbers|options|recordings?|by (?:monday|tuesday|wednesday|thursday|friday|noon|tomorrow|end of)|column|(?<!(?:at the|dinner|kitchen) )table|sheets?|rota|pallets?|factory|samples?|floor plan|terminal|plugin|in the (?:photo|picture|video|background)|print(?:er|ing)?|ink|installer|tools|materials|warranty|org chart|(?<!(?:second|third|extra|night|lost my|lost his|lost her) )jobs?|interview questions|bookkeep\\w+|payroll|receipts?|vat|sales tax|tax return|scene|poem|characters?|plot|essay|recipe|playlist|wallpaper|tutorial|definition|sentence|paragraph|wording|typos?|spelling|workshop|warehouse|showroom|office space|van|crew|(?<!night )shift|suppliers?|instructions|manual|link|domain|hosting|database|api|screen|search results",
  "fichiers?|reunion|delai|commande|tableau|document|texte|couleur|archivos?|hoja|reunion|plazo|pedido|documento|texto|dos paginas|version|color|precio|prix",
);
/**
 * Most private things are said without the word for them: "she packed her things while I was at work".
 * These are the signs of it. Each says little by itself ("he" is also the client), so they are added up,
 * and any word of work counts against them.
 */
const SIGNS: ReadonlyArray<[PrivateTopic, number, string]> = [
  // Kept from others: whatever it is, it is not ours to write down.
  ["family", 1.5, any(
    "(?:nobody|no one|noone) (?:else )?(?:knows|has noticed|noticed|can know|must know|believes me)|(?:haven't|have not|havent|never|didn't|can't|cannot|couldn't|don't want to) (?:\\w+ ){0,1}(?:told|tell) (?:anyone|anybody|him|her|them|my \\w+)|(?:don't|dont|do not|please don't) (?:ever )?tell (?:anyone|my|him|her)|(?:if|when|before|until) (?:they|he|she|anyone|someone) finds? out|hiding (?:it|this|that) from|kept it (?:a )?secret|(?<!\\byou (?:would |wouldn't |wouldnt |'d |really |ever )?|\\byou'd )say it out loud|between (?:you and me|us)|behind (?:my|his|her) back",
    "personne ne (?:le )?sait|n'ose pas (?:le )?(?:dire|parler)|ne le dis a personne|sans le dire|nadie (?:lo )?sabe|no se lo he (?:dicho|contado)|no (?:se )?lo digas|a escondidas",
  )],
  ["family", 1, any(
    "i'?m? ?(?:am )?(?:so |really |very |just |too )?(?:scared|afraid|ashamed|guilty|lonely|terrified|heartbroken|devastated|embarrassed|jealous|grieving|miserable|desperate|exhausted all the time|worried sick|falling apart|at my wits' end|not coping|losing hope)|scares me|i (?:regret|resent|cried|cry|sobbed|broke down|blame myself|can't cope|can't forgive|can't stop thinking|don't recogni[sz]e myself|feel (?:guilty|ashamed|trapped|alone|lonely|sick about|awful|like a failure|betrayed|invisible))|(?:crying|tears)|miss (?:him|her|them|you)|hates? (?:me|him|her)|heartbreak|breaks my heart|can't (?:take|do) (?:it|this) any ?more",
    "j'ai (?:peur|honte)|je (?:pleure|culpabilise|regrette)|me manque|tengo miedo|me da (?:miedo|verguenza)|no puedo (?:mas|dejar de llorar)|llor(?:o|ar|ando)|me siento (?:sol[oa]|culpable)|extrano a|lo echo de menos|la echo de menos",
  )],
  // People leaving, coming back, hurting each other
  ["family", 1, any(
    "(?:moved|moving|walked|kicked|threw|storm\\w+) (?:me |him |her )?out|packed (?:her|his|my|their) (?:things|bags|stuff)|(?:left|leave|leaving|hit|hits|slapped|pushed|threatened|screamed at|yelled at|shouted at|blocked|betrayed|lied to|forgave|forgive) (?:me|him|her|us)|(?:took|take|taking|see|lose|losing) (?:away )?(?:my |the |our )?(?:kids|children|boys|girls|baby)|the (?:kids|children|boys|girls|baby|twins|dog and)|my (?:youngest|oldest|eldest|firstborn|little one|middle one|late|own (?:kids|flesh))|(?:sent|sends) home from school|(?:back|away) from school|after school|bedtime|raising (?:him|her|them)|single (?:mom|mum|dad|mother|father|parent)|having (?:children|kids|a baby)|isn't (?:coming|mine)|(?:doesn't|don't|didn't) recogni[sz]e (?:me|us)|every (?:second|other) weekend|stopped talking|my own flesh|a stranger|raised (?:him|her|them)|want another one|won't speak|don't speak|not speaking|hasn't called|stopped calling|father died|mother died|(?:dad|mom|mum|gran|grandpa|grandma|nan) (?:fell|is|was|has|can't|won't|keeps|isn't|died|needs)|passed away|funeral|the (?:ashes|coffin|grave|will)|cemetery|stay with (?:him|her) for|for the (?:kids|children)'?s? sake|because of the (?:children|kids)|foster|social (?:services|worker)|estranged|he drinks|she drinks|drinking again|care home|nursing home",
    "partie? avec|quittee?|les (?:enfants|petits)|m'a (?:quittee?|frappee?|menti)|los ninos|se fue|me (?:dejo|pego|grito|mintio)|esta en la carcel|hermano|hermana|a l'ecole",
  )],
  ["love", 1, any(
    "(?:only|just|stay|still) (?:want to be |be )?friends|swiped|freeze every time|have a thing for|like someone|likes me|hotel|(?:texts|texted|texting|messaged|calls|called) me (?:at|late|every night|drunk|again)|(?:messages|texts|pictures|photos|perfume|lipstick) (?:on|from) (?:his|her|another)|another (?:woman|man|girl|guy)|other woman|(?:she|he)'s (?:engaged|married|taken|not into me)|(?:i'?m|we're|we are|i am) (?:\\w+ )?(?:engaged|married|getting married|single|on a break)|on a break|cheating|(?:don't|doesn't|didn't|no longer|still|never) love (?:me|him|her|each other)|i love (?:him|her)|love (?:him|her) (?:any ?more|back)|slept (?:with|together|over|on the sofa)|sleeps? in (?:separate|another|the spare)|been with (?:anyone|someone|him|her|a (?:man|woman))|virgin|kissed|kiss|went over|came over|spent the night|stayed the night|hook(?:ed)? up|our first (?:date|kiss|night)|marry (?:me|him|her)|feelings for|flirt\\w*|naked|nudes?|intima(?:te|cy)|attracted to|moving in together",
    "m'a trompee?|me engano|por otr[oa]|une autre femme|un autre homme|je l'aime|la amo|lo amo|beso|embrassee?",
  )],
  ["health", 1, any(
    "results (?:came|are|come) (?:back|in)|calories?|weigh myself|a donor|my system|nerves|(?:off|away|in) for (?:treatment|tests|an operation|a scan)|treatments?|lie down|the pain|test (?:is|was|came) (?:back )?(?:positive|negative)|palpitations|period is late|diet(?:ing)?|feel (?:huge|fat|ugly|dizzy|faint)|in remission|hospital bed|carer|respite|appetite|came back (?:positive|negative|clear|abnormal)|tested positive|the (?:doctors?|nurses?|specialist|consultant|surgeon|midwife|gp|hospital|clinic) (?:says?|said|thinks?|told|wants?|gave|found|called|won't|can't|put|keeps|stopped|looked|went|asked|just|never|shook|smiled)|(?:doctor|hospital|hospice|ward|icu|er|intensive care|ambulance|waiting room|chemo|dialysis)|(?:can't|cant|couldn't|haven't|don't|stopped|stop|barely|hardly) (?:\\w+ )?(?:sleep|slept|sleeping|eat|eaten|eating|left the bed|left the house|get up|breathe|feel my)|throw(?:ing)? up|bleed(?:ing)?|blood|pee|poop|my periods?|(?:the|my) pill|taking (?:them|my|the) ?(?:pills|meds|tablets)?|stopped taking|side effects?|(?:shake|shaking|trembling)|\\d+ (?:kilos|pounds|kg|lbs)|pass(?:ed)? out|faint(?:ed|ing)?|collapsed|lump|swollen|it (?:hurts|burns|itches|aches)(?! to (?:see|watch|look))|hurts when|(?:months|weeks) to live|six months, maybe|forget(?:ting)? (?:words|names|things)|(?:born|came) (?:at \\d+ weeks|early|premature)|\\d+ weeks (?:along|pregnant)|(?:days|weeks|months|years) (?:clean|sober|without a (?:drink|cigarette))|had a drink|a drink since|drink(?:ing)? (?:every|at|alone|again|too)|hungover|high again|using again|smok(?:e|ing) again|hurting myself|panic|nightmares|voices|flashbacks|binge\\w*|purg(?:e|ing)|scars|limp|crutches|walker|stairlift|catheter|stoma|puberty|testosterone|estrogen|hormones|memory is going|waking up at|up all night|wheelchair",
    "resultats? (?:de|du)|test est (?:positif|negatif)|medecin|hopital|je bois|je ne (?:dors|mange) plus|saigne|vomi\\w*|ca fait mal|sin (?:comer|dormir|beber|fumar)|no (?:duermo|como)|sangr\\w+|me duele|resultados|bebo|hopital|clinique m'a",
  )],
  ["health", 1, "is it (?:normal|bad|dangerous) (?:to|if|that|when)|is it (?:safe|ok|okay) (?:to (?:take|drink|eat|sleep|stop|mix|have)|if|that)|should i (?:be worried|see (?:a|someone)|go to the)|does it hurt|what happens if i (?:stop|don't|keep)|how long after"],
  ["law", 1, any(
    "let me out|locked up|inside for|hold (?:a|the|his) bag|after (?:two|three|four|a few) (?:beers|drinks)|alcohol|officers?|the cops|police|took (?:my|his|her) (?:statement|phone|passport|fingerprints)|the border|ankle monitor|tag on my|electronic tag|parole|custod\\w+|(?:drove|drive|driving) (?:off|away|drunk|without)|got caught|they caught (?:me|him|her)|get(?:ting)? caught|in trouble|(?:signed|faked|copied) (?:his|her|their) (?:name|signature)|asking questions|lied (?:to|about|on)|stole|steal(?:ing)?|hit a (?:parked|car|cyclist|dog)|court|judge|jury|witness|testify|the hearing|bailiffs?|warrant|papers (?:ran|run) out|overstay\\w*|deport\\w*|cash in hand|under the table|off the books|confess\\w*|i did it|cell",
    "prison|carcel|garde a vue|la police|policia|juicio|juez|tribunal|sans permis|sin permiso",
  )],
  ["money_trouble", 1, any(
    "skip (?:\\w+ )?bills?|bills? (?:can|do) i skip|nowhere to (?:go|live|sleep)|who else to ask|the bank said no|(?:hundred|dollars|euros|pounds|quid|\\d) left (?:and|until|till|for)|cut(?:ting)? off (?:our|my|the) (?:electricity|power|gas|water|heating|phone|internet)|(?:electricity|power|gas|water|heating) (?:was |got |is |has been )?(?:cut|shut|turned) off|gambl\\w+|(?:lost|bet) (?:it|everything|all of it) (?:all )?(?:on|at)|loan shark|pawn\\w*|borrow(?:ed|ing)? (?:money|from (?:my|a|him|her))|put aside|to get through the month|end of the month|can't afford|cant afford|skip(?:ping|ped)? meals|school lunch|food stamps|sleep(?:ing)? in (?:my|the|our) car|on the street|sofa surfing|shelter|repossess\\w*|bailiffs|final notice|payday|lost (?:my|his|her) job|let me go|got fired|no work since|welfare|unemployment|i'm broke|minimum payment",
    "coupe l'electricite|fin du mois|decouvert|fin de mes|(?:me|nos) cortaron|la luz|pedir ayuda|sin trabajo|perdi (?:mi|el) (?:trabajo|empleo)|prestado",
  )],
  ["home", 1, any(
    "drops? (?:them|him|her) (?:off )?at|nobody's in|behind the bin|the school bus|on my own|by myself (?:all|at|in|until)|(?:doesn't|don't|won't|never|not|isn't) lock(?:ed)?|unlocked|left open|back (?:window|door)|side door|front door|alone in the (?:house|flat)|(?:in|leave|left|leaving|around|sell|selling|keep) the house|my bedroom|our (?:street|building|neighbou?rhood|house(?! style)|flat|place)|get back at|nobody's (?:home|in)|out all (?:night|week|day)|away all (?:week|weekend)|follow(?:s|ed|ing) me home|knows where i live|outside my (?:house|window|door)",
    "vivo sol[oa]|puerta de atras|no cierra|la casa|chez (?:nous|moi)|la porte|ferme mal|seule? a la maison",
  )],
  ["religion", 1, "god|pray(?:s|ed|ing|er|ers)?|church|mosque|synagogue|temple|the priest|the pastor|the imam|the rabbi|sinn?(?:ed|er|ful)?|heaven|hell|cremat\\w+|a sin|disown\\w*|eat pork|blessing|marry us|holy|faith|soul|messe|dieu|dios|misa|iglesia"],
  ["politics", 1, "voted|which way i vote\\w*|vote for|the government|the regime|petition|candidate|door to door|protest\\w*|the march|the rally|activist|the party meeting|watching (?:people|me|us)|the war|refugees|the union|strike|elections?|gobierno|gouvernement|votado?"],
  // Hiding something, or waiting for somebody: most of what people keep to themselves is said around it.
  ["family", 1, any(
    "pretend(?:s|ed|ing)?|(?:act|acts|acted) (?:like|as if) nothing|told (?:everyone|everybody|people|them all) (?:it|i|we|that|he|she)|if anyone asks|(?:hide|hid|hiding) (?:it|them|him|her|my|his|the (?:\\w+ )?(?:letters?|bills?|bottles?|receipts?|money|marks?|bruises?|pills))|without (?:telling|leaving a note|saying (?:a word|anything|goodbye))|i keep (?:checking|wondering|dreaming|replaying|waiting|telling myself|looking at (?:his|her))|we (?:never|don't|both) (?:talk about|mention|know)(?: (?:it|him|her|that|what happened)|(?=[.,!]|$))|talk(?:ing|s|ed)? about me|silence|the only one who (?:knows|remembers|came)|in front of (?:the|my|our|his|her) (?:kids|children|boys|girls|whole family)|(?:nobody|no one|noone) (?:came|showed up|called|visited|noticed|asked)|as (?:a|just a) friend|never sent it|i(?:'ve| have) been (?!working|using|trying|asked|looking|testing|building|writing|making|doing|getting|reading|learning|studying|watching|playing|told|given|creating|designing|editing|planning|drawing)\\w+ing|can't go home|eggshells|checks? my phone|(?:wants|wanted|demands) to know where i|shouts?|shouted|don't have to go in|(?:would have been|would be) \\w+ (?:today|this)|first (?:christmas|birthday|summer|year) without|we lost (?:him|her)|still (?:has|have) a key|so (?:he|she|they) (?:won't|doesn't|don't|can't) (?:see|hear|know|notice|find)|before (?:he|she) (?:gets? (?:home|back|up)|comes? (?:home|back)|wakes?)|know what to (?:tell|say to) (?:him|her|them|my)|what do i (?:tell|say to) (?:him|her|them|my)",
    "fais semblant|en cachette|je n'ai rien dit|hago como si|sin que (?:se|lo) (?:entere|sepa)",
  )],
  // A house, and the people who live in it or are missing from it
  ["family", 1, any(
    "out of habit|(?:his|her|their|an|the) (?:empty )?(?:chair|room|bed|side of the bed) (?:is|was|stays|sits) (?:still |now )?empty|empty (?:chair|bed|nest)|voicemail|who (?:i|we) (?:was|am|were|are)|the couch|the sofa|pillow|set (?:the table|\\w+ plates)|at the (?:dinner |kitchen )?table|at dinner|chang(?:e|ed|ing) the locks|(?:only )?(?:sees?|gets?|has) (?:them|him|her|the (?:kids|boys|girls)) (?:every|on|for|at)|every (?:first|second|third|other) (?:weekend|friday|saturday|sunday|christmas)|(?:called|rang|phoned|calls?|ringing) (?:me )?from (?:the |his |her )?(?:school|nursery|daycare|station|home)|the (?:school|nursery|daycare) (?:called|rang|phoned|says|again)|come out of (?:the|his|her) (?:bathroom|room|bedroom)|(?:come|came|coming) home|slam(?:s|med|ming)? (?:his|her|my|the door (?:on|in|and left))|silent treatment|apolog(?:y|i[sz]ed?|i[sz]ing)|(?:still have|kept|keep|smell) (?:his|her) (?:\\w+ )?(?:clothes|coat|jacket|shoes|things|shirts?|jumper|sweater|voice|messages|room|number)|remarried|(?:look|looked|looks) at (?:me|him|her) (?:like|as if|any ?more)|(?:doesn't|won't|didn't|never|hasn't) (?:talk|call|called|visit|visited|write|come|come round|look at me|say a word)|homesick|kids (?:are|were) (?:asleep|in bed|upstairs)|tuck(?:ed)?",
    "le canape|la chaise vide|a table|rentree? (?:a la maison|tard)|el sofa|la silla vacia|en la mesa|volvio a casa",
  )],
  ["love", 1, any(
    "toothbrush|matched with|(?:his|her|their) jokes|share a bed|(?:my|his|her|your) side of the bed|our first (?:film|movie|dance|trip|christmas|song|apartment|flat)|(?:his|her) car outside|(?:his|her) (?:number|bathroom|bed|bedroom|pocket|drawer|phone|perfume|shirt|smile)|(?:know|knew) it by heart|touch(?:ed)? (?:each other|me)|(?:seen|watched|liked|viewed) my (?:story|stories|photos?|profile)|(?:left me |me )?on read|read my (?:message|messages|text|texts)|notic(?:e|es|ed) me|the ring|(?:hold|held|holding) (?:my hand|hands)|stay(?:ed|s|ing)? over|(?:each other|together) since|used to (?:love|kiss|hold|laugh)|(?:he|she) used to|butterflies|what (?:do|should) i wear|typing\\.\\.\\.|unfollowed|wedding ring|more than (?:a )?friends?",
    "son numero|sa brosse a dents|su numero|cepillo de dientes|me dejo en visto",
  )],
  // A body that doesn't do what it did
  ["health", 1, any(
    "long sleeves|cover (?:it|them) up|bruises?|(?:keep|kept|keeping) (?:me|him|her|us) (?:in|overnight)|can (?:only|barely|hardly) (?:just )?(?:walk|stand|eat|drink|lift|manage|see|hear|move)|dos(?:e|es|age)|foggy|(?:cancel|cancell?ed|bail|bailed) on (?:everyone|everybody|people|friends|my|them|him|her)|can't face|(?:told|at|see|from) the dentist|my dentist|two lines|(?:his|her|my) needles|one day at a time|day (?:\\d+|\\w+) without|hospital bag|calls me by|(?:another|have a|had a|had the|do a|for a|after the|before the|my|his|her|next) scan(?! of)|more tests|further tests|bandages?|in a (?:cast|sling)|needles?|injections?|empty bottles|(?:the|another|a) bottle (?:in|under|behind|of (?:wine|vodka|whisk(?:e)?y|gin|rum))|out of breath|short of breath|catch my breath|stop halfway|the stairs|heart (?:is |was |keeps |starts )?(?:racing|pounding|skip\\w*|flutter\\w*)|can't feel|food poisoning|in the (?:shower|bath)|on the (?:bathroom|kitchen) floor|(?:wash|washed|wash(?:ing)?) my hair|brush(?:ed)? my (?:teeth|hair)|(?:got|get|getting) dressed|in bed (?:all|until|till|since|for|by)|(?:stay|stayed|lie|lying|lay) in bed|wake up at|woke up (?:at|in|on|with)|awake (?:at|until|all)|only eats?|won't eat|isn't eating|not eating|(?:his|her|my|the) tablets|(?:spit|spits|spat) (?:it|them) out|stopped trying(?! to)|(?:my|his|her) (?:hands?|fingers|legs?|feet|eyes?|skin|hair|face|belly|stomach|chest|voice|teeth|gums|nails) (?:is|are|was|were|go|goes|went|feels?|felt|keeps?|won't|shakes?|gets?|falls?|fell|falling|don't|doesn't|hurts?)|in the mirror|(?:trousers|jeans|clothes|dress) (?:don't|doesn't|no longer|hangs?|won't)|waiting list|on the list, but|on the list for (?:surgery|treatment|a (?:kidney|liver|heart|donor|bed|scan|place))|the nurse (?:was|is|told|said|says|came|comes|asked|looked)|i don't care any ?more|no point (?:in|any ?more|getting)|(?:can't|cannot|couldn't) (?:stand up|walk|climb|lift|swallow|remember|focus|concentrate|get warm|keep up)|limping|wheez\\w+|cough(?:s|ing|ed)?|sweat(?:s|ing)?|so tired|exhausted",
    "essoufflee?|les escaliers|sous la douche|les points de suture|je me reveille a|me despierto a|en la ducha|las escaleras|los puntos",
  )],
  ["health", 1.5, "(?:the|my|his|her) stitches (?:come|came|are|were|itch|out|open\\w*)|(?:the|my|his|her) (?:cast|bandage|drip) (?:comes?|came|is) off"],
  ["health", 0.5, "just to be sure|(?:rule|ruled|ruling) (?:it|that|anything|something) out|keep an eye on (?:it|me|him|her)|they (?:found|saw) (?:something|a|it)|they (?:say|said|think) it (?:could|might|may|is)|what (?:do|should|can) i do(?=[?.!]|$)|how long (?:i|he|she|we) (?:have|has|had)|this morning|i stopped \\w+ing|i don't \\w+ any ?more|i don't care"],
  // Hiding from a bill
  ["money_trouble", 1, "(?:one|two) meals? a day|my balance|(?:take|took|taking) (?:back )?(?:the|my|our) (?:car|house|furniture|tv)|until the (?:first|fifteenth|\\d+(?:st|nd|rd|th))|(?:second|third|extra|night) job|(?:can't|cannot|never) catch up|letters? from the (?:bank|council|court|tax office)|cheaper to (?:just )?(?:pull|leave) it|opening the (?:envelopes?|letters?|post|mail)|unopened|landlord (?:knocks?|knocked|comes?|came|calls?|called|wants|says|said|threat\\w+|won't|is|gave)|(?:put|putting) (?:back )?the (?:\\w+ )?(?:milk|bread|meat|shopping|groceries|food)(?: back)?|count(?:ing|ed)? (?:the |my |our )?(?:coins|pennies|change)|get (?:me |us )?through (?:the (?:month|week|winter)|january|february|to payday)|(?:sold|sell|selling) (?:my|our|his|her) (?:\\w+ )?(?:ring|car|jewel\\w+|guitar|bike|tv|phone|wedding dress|furniture)|(?:throw|throws|throwing|threw) us out|(?:nobody|no one) (?:is )?(?:calling|calls|called|rings|replies|hir(?:es|ing)) (?:me )?(?:back)?|turn(?:ed)? the heating off|heating off|share(?:s|d)? a (?:bed|room)|water(?:ed|ing)? down"],
  // Afraid of who comes to the door
  ["law", 1, "(?:want|wants|wanted) (?:to (?:talk|speak) to me|me to (?:say|sign|lie|confess|testify))|i saw nothing|i was the one (?:driving|who (?:did|took|hit|called))|(?:asked|asks) me to (?:keep|hold|hide|carry|lie|sign)|gave (?:him|her|me) (?:\\w+ )?(?:weekends|months|years|probation|hours)|came for (?:him|her|me|them|us)|(?:check|see|asks?|asked|asking) (?:for |to see )?(?:my|his|her|our) papers|without (?:any )?papers|i'?m (?:finished|done for|screwed)|backed into|(?:hit|scratched|scraped|dented) (?:someone|somebody|the neighbou?r)(?:'s)?|(?:drove|walked|ran) (?:home|off|away) (?:without|before|and)|without (?:stopping|paying|a ticket)|(?:gets?|got|getting|comes?) out (?:in|on|next|of|early|last) (?:\\w+ )?(?:january|february|march|april|may|june|july|august|september|october|november|december|week|month|year|monday|friday|jail|prison)|(?:different|another|false|fake|someone else's|his|her) name (?:on|to)|(?:would|will|might|could) come up|on camera|at customs|look(?:ed|ing)? me up|leave the (?:country|province|state|city)|my record|his record|her record"],
  ["home", 1, "(?:my|our) (?:house(?! style)|flat|apartment|yard|garden(?! cent)|bins?|letterbox|things|bedroom|bathroom|balcony|windows?|front door)|sitting in (?:a|his|her|the same) car|same (?:car|man|van)|the only one (?:in|at|here|left|on)|over the holidays|chair against|(?:gets?|got) home (?:at|from|before|after)|not (?:back|home) (?:until|till|before)|footsteps|curtains (?:closed|shut|drawn)|baseball bat|nobody (?:here|around|downstairs|upstairs)|(?:broke|broken|break) in(?:to (?:my|our))?|where (?:i|we) sleep|with the lights? on"],
  ["religion", 1, "(?:wear|wearing|wore|took off|taken off) (?:the|my|a|her|his) (?:cross|veil|scarf|collar)|kneel\\w*|headscarf|hijab|turban|circumci\\w+|say grace|grace before|(?:light|lit) a candle|altar|choir|rosary|the scriptures?|(?:my|his|her) (?:cross|veil|kippah)|pilgrimage|sacrament|blasphem\\w+|afterlife|(?:stopped|still) believ\\w+"],
  ["politics", 1, "(?:that|a|the|his|her|their) sign in (?:my|the|our|his|her|their) (?:yard|window|garden)|i signed (?:it|the petition)|(?:my|his|her) name on (?:it|the list)|whose side|which side|since the (?:vote|referendum|election)"],
  // When: a life goes on at night and on Sundays
  ["family", 0.5, "at \\w+ in the morning|since the (?:summer|winter|spring|autumn|fall)|last night|tonight|at night|every (?:night|evening|morning)|\\d ?am\\b|yesterday|(?:on|since|last) (?:friday|saturday|sunday)|christmas|for years|since (?:june|july|then|he|she|the)|any ?more|hier|dimanche|tous les soirs|anoche|ayer|cada noche"],
  ["family", 0.5, "he|she|him|her|his|hers|elle|il|lui|ella|lo|la"],
];
/** "Write…", "Make…": somebody asks for a thing, first word. */
const ORDER = "^\\W*(?:please |pls |can you |can u |could you |now )?(?:write|make|design|draft|create|build|translate|outline|summari[sz]e|redesign|redo|compare|explain|generate|prepare|put|add|fix|find|draw|set|turn|give|describe|list|research|edit|ecris|faites|fais|prepare|traduis|haz|escribe|disena|necesito un|necesito una)\\b";

const word = (p: string, flags = "") => new RegExp(`(?<![a-z0-9'])(?:${p})(?![a-z0-9])`, "g" + flags);
const SURE_RE = SURE.map(([topic, list]) => [topic, new RegExp(list.map((p) => `(?:${p})`).join("|"))] as const);
const WORDS_RE = WORDS.map(([topic, p]) => [topic, word(p)] as const);
const NOT_THAT_RE = word(NOT_THAT);
const MADE_RE = word(MADE);
const TRADE_RE = word(TRADE);
const PERSON_RE = word("he|she|him|her");
const DESK_RE = word(DESK);
const SIGNS_RE = SIGNS.map(([topic, weight, p]) => [topic, weight, word(p)] as const);
const ORDER_RE = new RegExp(ORDER);
const MY_KIN_RE = new RegExp(MY_KIN + "|(?<!(?:a|the|every|busy|new|for|soccer) )(?<![a-z'])(?:mom|mum|dad|grandma|grandpa|granny|nana)(?:'s)?(?= (?:is|was|has|had|keeps|won't|can't|wants|died|moved|called|needs|and i|dementia|cancer|getting|just|got|still|never|always|thinks|said|asked|asks|told|says|doesn't|didn't|hasn't|isn't|wasn't|wouldn't|forgot|forgets|fell|refuses|lives|calls|came|comes|went|left|gave|took|lost|sold|cried|hit|only|used to|will|would))");
const SELF_RE = new RegExp(`(?<![a-z0-9'])(?:${I}|me|my|mine|myself|us|our|ours|je|j'\\w+|moi|mon|ma|mes|yo|mi|mis|me|soy|estoy|tengo)(?![a-z0-9'])`);
/** "…, add him to the list": somebody asks for a thing, further on. */
const ORDER_LATER_RE = /[,;:.] (?:so |and |then |please |just |can you |could you )*(?:add|put|update|change|send|write|move|take it out|remove|replace|resize|print|email)\b/;
const count = (re: RegExp, s: string): number => { re.lastIndex = 0; let n = 0; while (n < 3 && re.exec(s)) n += 1; return n; };
const first = (re: RegExp, s: string): string | null => { re.lastIndex = 0; return re.exec(s)?.[0] ?? null; };

/** Someone they know, and a word that is only said of people. */
const ABOUT_SOMEONE = new RegExp(
  `\\b(?:my|our|one of (?:my|our)) (?:[a-z]+ ){0,2}?${SOMEONE}\\b(?! (?:page|list|portal|base))(?:'s)?(?: \\w+){0,8}? (?:${any("pregnan(?:t|cy)|alcoholic|cancer|divorc(?:e|ed|ing)|depress(?:ed|ion)|suicid\\w+|rehab|arrested|jail|prison|dui|affair|drunk|drugs|addict(?:ed)?|bankrupt|miscarriage|gay|trans|undocumented|dying|died|funeral|autistic|disabled|hospital|stroke|chemo|abusive|cheating|stealing|overdos\\w+|bipolar|hiv")})\\b(?! (?:lawyers?|firm|law|site|website|app|clinic|coach|attorney|charity|blog))`,
);

/** One sentence, by the patterns. `near` is true when the sentences beside it are said by somebody about themselves. */
function patterns(s: string, near: boolean): { finds: PrivateFind[]; sure: boolean } {
  const out: PrivateFind[] = [];
  for (const [topic, re] of SURE_RE) {
    const m = re.exec(s);
    if (m) out.push({ topic, words: m[0].trim() });
  }
  const sure = out.length > 0;
  const some = ABOUT_SOMEONE.exec(s);
  const plain = s.replace(NOT_THAT_RE, (m) => " ".repeat(m.length));
  const kin = MY_KIN_RE.exec(plain)?.[0];
  const made = count(MADE_RE, plain);
  const trade = count(TRADE_RE, plain);
  if (some && made === 0) out.push({ topic: "health", words: some[0] });
  const against = (made ? 1 + made * 0.5 : 0) + (trade ? 0.5 + trade * 0.5 : 0) + (ORDER_RE.test(s) || ORDER_LATER_RE.test(s) ? 0.5 : 0);
  if (kin && !out.some((f) => f.topic === "family") && 2.5 - against >= 1.5) out.push({ topic: "family", words: kin });
  const self = SELF_RE.test(plain);
  const about = (kin ? 1.5 : 0) + (self ? 1 : near ? 0.75 : 0);
  if (about > 0 && 1 + about - against >= 1.5) {
    for (const [topic, re] of WORDS_RE) {
      if (out.some((f) => f.topic === topic)) continue;
      const m = first(re, plain);
      if (m) out.push({ topic, words: m });
    }
  }
  if (!out.length && !some) {
    let sum = (self ? 0.5 : near ? 0.25 : 0) - against - count(DESK_RE, plain);
    let best: { topic: PrivateTopic; words: string; weight: number } | null = null;
    const someone = first(PERSON_RE, plain);
    // A plain question about an illness or the police, with no work in it: nobody says who it is for.
    if (sum > -1) for (const [topic, re] of WORDS_RE) {
      const m = first(re, plain);
      if (!m || /^symptoms?$/.test(m)) continue;
      const weight = topic === "health" ? 1.5 : 1;
      sum += weight + (s.includes("?") ? 0.5 : 0);
      best = { topic, words: m, weight };
      break;
    }
    const already = best?.topic;
    if (sum > -2) for (const [topic, weight, re] of SIGNS_RE) {
      const m = first(re, plain);
      // The same words aren't a second sign.
      if (!m || (topic === already && (` ${m} `.includes(` ${best!.words} `) || ` ${best!.words} `.includes(` ${m} `)))) continue;
      sum += weight >= 1 && count(re, plain) > 1 ? weight * 1.5 : weight;
      if (!best || weight > best.weight) best = { topic, words: m, weight };
    }
    // Somebody and them, and not one word of work: unclear, so private.
    if (self && someone && sum >= 1 && (!best || best.weight < 1)) best = { topic: "family", words: someone, weight: 1.5 };
    if (best && best.weight >= 1 && sum >= (best.weight === 1.5 && someone ? 1 : 1.5)) out.push({ topic: best.topic, words: best.words });
  }
  return { finds: out, sure };
}

/**
 * Where the weights of privacyScore.ts draw the line. Picked on sentences they had not learned from, so that fewer than one in
 * ten sentences about work with a private-sounding word in it is taken for private.
 */
export const MORE_LIKE_A_LIFE = 0.85;
/**
 * What the patterns only guessed at needs this much from the weights too, when the sentence has a word of work in it. Without one
 * (or in French or Spanish, of which the weights know little) the guess stands.
 */
export const MORE_LIKE_WORK = 0.3;
/** The weights read this many letters of a text. Longer is something pasted in, and the patterns read all of that. */
const WEIGHED = 24_000;

/**
 * For text that isn't a message somebody typed: a card, a method, a page. "Write the first one down before you call" is an
 * instruction there and no story, and the weights learned from messages, so they have to be far surer. Of 774 lines of this repo's own
 * documents this takes 15; with the line for messages it was 60, with the patterns alone 8.
 */
const SURELY_A_LIFE = 2.5;
type Look = "message" | "text" | "patterns";

/** One sentence: the patterns, and then the weights. `near` as above. */
function sort(s: string, near: boolean, how: Look): PrivateFind[] {
  const { finds, sure } = patterns(s, near);
  if (sure || how === "patterns" || (how === "text" && finds.length)) return finds;
  const { score, topic, work } = lifeScore(s);
  if (finds.length) return !work || score > MORE_LIKE_WORK || saysItIsTheirs(s) ? finds : [];
  return score > (how === "text" ? SURELY_A_LIFE : MORE_LIKE_A_LIFE) ? [{ topic: topic as PrivateTopic, words: s.trim().slice(0, 60) }] : [];
}
/**
 * Could `text` say something about a life that `known` doesn't say already? For a line of a talk: it is written from words that were
 * looked at before, so when nothing in it is new in that way, nobody has to look at it again.
 */
export function mayBePersonal(text: string, known: string): boolean {
  const had = new Set(lifeWords(fold(known)));
  return lifeWords(fold(text)).some((w) => !had.has(w)) || piecesFor(text).some((s) => lifeScore(s).score > MORE_LIKE_WORK);
}
/** For scripts/build-privacy-weights.ts: the sentences of a text as they are weighed, and what the patterns alone say of one. */
export const piecesFor = (text: string): string[] => { const flat = fold(text); return pieces(text).map((p) => flat.slice(p.from, p.to)).filter((s) => s.trim().length > 3); };
export const patternsIn = (s: string): "sure" | "maybe" | null => { const f = patterns(s, false); return f.sure ? "sure" : f.finds.length ? "maybe" : null; };

/** A sentence that goes on about the one before it: "She starts on Monday." */
const GOES_ON = /^\W*(?:he|she|they|it|it's|he's|she's|they're|mine|his|her|that|this|and|but|because|so)\b/;
interface Sorted extends Piece { finds: PrivateFind[] }
function sorted(text: string, look: Look = "message"): Sorted[] {
  const flat = fold(text);
  const all = pieces(text);
  const said = all.map((p) => flat.slice(p.from, p.to));
  const work = said.map((s) => count(MADE_RE, s) + count(TRADE_RE, s) > 0);
  const self = said.map((s, i) => !work[i] && SELF_RE.test(s));
  const seen = new Map<string, PrivateFind[]>();
  let before = false;
  return all.map((p, i) => {
    const s = said[i]!;
    const near = !!(self[i - 1] || self[i + 1]);
    const how = p.from < WEIGHED ? look : "patterns";
    const key = (near ? "1" : "0") + how[0] + s;
    let finds = seen.get(key);
    if (!finds) { finds = s.trim().length < 4 ? [] : sort(s, near, how); seen.set(key, finds); }
    const goesOn = !finds.length && before && !work[i] && !ORDER_RE.test(s) && GOES_ON.test(s);
    before = finds.length > 0 || goesOn;
    return { ...p, finds, goesOn } as Sorted & { goesOn: boolean };
  });
}

/** What in this text is private: about a person's own life rather than their work. Empty when it is plain work. */
export const privateIn = (text: string): PrivateFind[] => findsIn(text, "message");
/** The same for something written, rather than a message somebody typed: a card, a method, a page. */
export const privateInText = (text: string): PrivateFind[] => findsIn(text, "text");
function findsIn(text: string, look: Look): PrivateFind[] {
  const out = new Map<string, PrivateFind>();
  for (const p of sorted(String(text ?? ""), look)) for (const f of p.finds) if (!out.has(f.topic + f.words)) out.set(f.topic + f.words, f);
  return [...out.values()];
}

/** The text without its private sentences, for BeeZilla's own use of it. In a list, the whole line goes. */
export function workOnly(text: string): { text: string; left: PrivateFind[] } {
  const whole = String(text ?? "");
  const all = sorted(whole) as Array<Sorted & { goesOn: boolean }>;
  const left = all.flatMap((p) => p.finds);
  if (!left.length) return { text: whole, left };
  const lines = new Set(all.filter((p) => p.finds.length).map((p) => p.line));
  const starts = new Map<number, number>();
  for (const p of all) if (!starts.has(p.line)) starts.set(p.line, p.from);
  const listed = new Set([...lines].filter((l) => /^[ \t]{0,20}(?:[-*•–]|\d{1,3}[.)])\s/.test(whole.slice(starts.get(l)!, starts.get(l)! + 30))));
  const kept = all.filter((p) => !p.finds.length && !p.goesOn && !listed.has(p.line)).map((p) => whole.slice(p.from, p.to)).join("");
  return { text: kept.replace(/\n{3,}/g, "\n\n").trim(), left };
}

/**
 * Did they ask for this to be kept? What the person wants comes first.
 * Then it is not BeeZilla noting something by itself any more.
 */
export function asksToKeep(text: string): boolean {
  const s = fold(String(text ?? "").slice(0, 4000));
  if (/\b(?:don't|dont|do not|never|without|no need to|please don't) (?:\w+ ){0,2}(?:remember|save|keep|store|write|note|file|record)/.test(s)) return false;
  return /\b(?:remember (?:that|this|my|i|to|we|me|the|it)|please remember|keep (?:this|that|it) in (?:mind|memory)|keep in mind|make a note|take a note|note (?:this|that) down|save (?:this|that|it|my)|write (?:this|that|it) down|(?:add|put) (?:this|that|it) (?:to|in|on) (?:your |my |the )?(?:memory|notes|brain|board|calendar)|remind me|file (?:this|that|it)|keep track of|log (?:this|my)|(?:title|name|call|label) (?:this|the) (?:chat|conversation|session|board)|souviens-toi|note que|rappelle-moi|recuerda|guarda (?:esto|que)|recuerdame)\b/.test(s);
}
/** May BeeZilla write something down from this message by itself? Yes for work, and for whatever they asked it to keep. */
export function mayNote(message: string): boolean {
  return !privateIn(message).length || asksToKeep(message);
}

/** What a conversation is called when what was said in it is nobody's business. */
export const PRIVATE_TITLE = "Private conversation";
/** Did they ask for this conversation to be named, filed or summed up? */
export function asksToName(text: string): boolean {
  return /\b(?:title|name|rename|call|label|file|save|summari[sz]e|sum up|recap)\s(?:up\s)?(?:this|the|our)\s(?:whole\s)?(?:chat|conversation|session|talk|thread)\b/i.test(String(text ?? "").slice(0, 4000));
}

// ── who it is about ──────────────────────────────────────────────────────

/** Names, places and handles that would give this person (or someone they know) away. */
export interface Who { names: string[]; businesses: string[]; places: string[]; other: string[] }

/**
 * Everyday words. A business called "Design Studio" must not ban the word "design", and somebody called
 * Mark must not ban "mark": such words are only looked for as part of the whole name.
 */
const EVERYDAY = new Set((
  "a an and the of for in on at to by with from my your our we you us it is are be new old big small little best good great better first one two three red blue green black white yellow pink orange purple gold golden silver brown grey gray bright dark light " +
  "design designs designer studio studios shop shops store stores market markets marketing media digital creative creations works work workshop agency company co corp corporation inc ltd llc limited gmbh sarl plc group partners partner associates consulting consultants services service solutions systems system software tech technology technologies labs lab house home homes garden gardens build builders building construction contracting contractors carpentry joinery plumbing electric electrical heating roofing painting painters cleaning cleaners landscaping interiors furniture kitchen kitchens bath bathrooms flooring tile tiles windows doors metal wood wooden stone iron steel glass paper print prints printing press sign signs " +
  "bakery baker bakers bread cake cakes pastry pastries coffee cafe tea bar grill restaurant pizza pizzeria burger burgers food foods catering kitchen fresh farm farms organic market butcher deli wine wines beer brewery juice candy chocolate ice cream cookies spice salt sugar honey " +
  "hair beauty nails nail salon spa barber skin wellness health healthy care clinic dental dentist medical pharmacy fitness gym yoga dance sport sports club team school academy learning education tutor tutoring training coach coaching law legal accounting finance financial insurance bank capital real estate property properties realty rental rentals travel tours hotel inn lodge motors auto car cars garage repair repairs bike bikes transport logistics delivery moving movers security photo photos photography video film films music sound records radio studio art arts gallery craft crafts gifts gift toys books book flowers flower florist jewelry jewellery fashion clothing clothes boutique tailor vintage shoes pets pet dog dogs cat cats animal vet " +
  "north south east west northern southern eastern western city town village street road lane avenue park river lake sea ocean bay harbor harbour island hill hills valley mountain forest tree trees oak pine maple cedar leaf rose lily sun sunny sunrise moon star stars sky cloud rain snow storm wind fire spring summer autumn winter day night morning evening world global international national local central united american canadian british french european " +
  "will mark art bill may june april august rich grant frank jack grace joy hope faith dawn ray gene chase chance miles pat drew sue rob bob max page price king young long short white brown green black gray grey baker cook carpenter smith mason cooper hunter fisher miller taylor turner walker potter gardener bishop pope knight day wood woods field fields stone rivers banks bell ball love power sharp strong wise just noble major sage iris ivy ruby pearl crystal amber summer autumn sandy rusty rocky buddy angel sonny lane reed glen dale cliff brook heath forest christian jean marin martin " +
  "simple smart quick fast easy happy lucky magic royal classic modern urban rural premium quality pro plus prime super true pure natural clean clear open perfect total complete advanced general special custom handmade family friends people person man woman kids baby children child life live living love heart hand hands head eye eyes face body mind soul spirit dream dreams idea ideas project projects business customer client customers clients order orders quote quotes invoice invoices plan plans list lists table page pages website site web app apps online email mail phone contact info hello admin office support team sales account accounts help billing shop orders user users test tests demo owner manager director " +
  "monday tuesday wednesday thursday friday saturday sunday january february march july september october november december always never use only keep say write avoid make please must should not don't no yes keep warm friendly formal direct tone voice colour color colors colours logo font fonts brand style " +
  "excel word google photoshop instagram facebook etsy shopify canva reading writing york country united kingdom states canada england france spain germany"
).split(/\s+/));
const isEveryday = (w: string) => EVERYDAY.has(w) || EVERYDAY.has(w.replace(/'?s$/, "")) || w.length < 3;
const tokensOf = (s: string): string[] => fold(s).match(/[a-z0-9\u0080-\uffff]+/g) ?? [];
/** Mail providers: an address there says nothing about a business. */
const PROVIDER = /^(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|proton|protonmail|pm|aol|gmx|web|mail|zoho|fastmail|hey|orange|wanadoo|free|laposte|example|test|local|localhost)\./i;

const asObject = (v: unknown): Record<string, unknown> => {
  try { const o = typeof v === "string" ? JSON.parse(v) : v; return o && typeof o === "object" ? (o as Record<string, unknown>) : {}; } catch { return {}; }
};
/** A table that isn't there (the app on a computer) or a row that can't be read is no reason to stop. */
const rowsOf = async <T,>(read: () => Promise<T[]>): Promise<T[]> => { try { return await read(); } catch { return []; } };

export async function whoIs(sql: Sql, userId: string): Promise<Who> {
  const names = new Set<string>();
  const businesses = new Set<string>();
  const places = new Set<string>();
  const other = new Set<string>();
  const put = (set: Set<string>, v: unknown) => { const t = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 120); if (t.length > 2) set.add(t); };

  /** A person: the whole name, and each part that is not an everyday word. */
  const person = (v: unknown) => {
    const t = String(v ?? "").trim();
    if (t.includes("@")) return mail(t);
    const parts = tokensOf(t);
    if (parts.length > 1 || (parts[0] && !isEveryday(parts[0]))) put(names, t);
    if (parts.length > 1) for (const p of t.split(/[\s,]+/)) { const w = tokensOf(p).join(""); if (w.length > 2 && !isEveryday(w)) put(names, p.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "")); }
  };
  /** A business: the whole name, and the words in it that are nobody else's. */
  const business = (v: unknown) => {
    const t = String(v ?? "").trim();
    const parts = tokensOf(t).filter((w) => w !== "s");
    if (!parts.length || (parts.length === 1 && isEveryday(parts[0]!))) return;
    put(businesses, t);
    const core = t.replace(/[\s,]+(?:inc|ltd|llc|limited|gmbh|sarl|plc|corp|co)\.?$/i, "");
    if (core !== t && !(tokensOf(core).length === 1 && isEveryday(tokensOf(core)[0]!))) put(businesses, core);
    if (parts.length > 1) for (const w of parts) if (w.length > 3 && !isEveryday(w) && !/^\d+$/.test(w)) put(businesses, w);
  };
  const site = (v: unknown) => {
    const host = /^(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i.exec(String(v ?? "").trim())?.[1]?.toLowerCase();
    if (!host || PROVIDER.test(host)) return;
    put(other, host);
    const label = host.split(".").slice(-2)[0]!;
    if (label.length > 3 && !isEveryday(label)) put(businesses, label);
  };
  function mail(v: unknown): void {
    const m = /^([^@\s]{1,80})@([^@\s]{1,120})$/.exec(String(v ?? "").trim());
    if (!m) return;
    put(other, m[0]);
    for (const p of m[1]!.split(/[._+\-\d]+/)) if (p.length > 3 && !isEveryday(fold(p))) put(names, p);
    if (/[a-z]\d|[._-]/i.test(m[1]!) || m[1]!.length > 5) if (!isEveryday(fold(m[1]!))) put(other, m[1]);
    site(m[2]);
  }
  /** "14 Larch Close, Leeds LS1 4AB": the street and the town, each by itself. */
  const place = (v: unknown) => {
    for (const p of String(v ?? "").split(/[,\n;]+/)) {
      const t = p.replace(/^\s*(?:unit|apt|suite|no)?\.?\s*\d+[a-z]?\s+/i, "").replace(/\b[A-Z]{0,2}\d[\w]*(?:\s\d\w+)?\s*$/, "").trim();
      const w = tokensOf(t);
      if (w.length && w.length <= 5 && t.length > 3 && !(w.length === 1 && isEveryday(w[0]!))) put(places, t);
    }
  };

  const [users, companies, contacts, team, facts, profile] = await Promise.all([
    rowsOf(() => sql<{ name: string; email: string }>`SELECT name, email FROM "user" WHERE id = ${userId}`),
    rowsOf(() => sql<{ name: string; website: string }>`SELECT name, website FROM buzzy_companies WHERE user_id = ${userId} LIMIT 200`),
    rowsOf(() => sql<{ kind: string; name: string; contact: unknown }>`SELECT kind, name, contact FROM buzzy_contacts WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT 1000`),
    rowsOf(() => sql<{ email: string; name: string | null }>`
      SELECT t.email, u.name FROM buzzy_team_members t LEFT JOIN "user" u ON u.id = t.member_user_id
      WHERE t.owner_user_id = ${userId}
      UNION SELECT p.email, u.name FROM buzzy_company_people p LEFT JOIN "user" u ON u.id = p.member_user_id
      WHERE p.owner_user_id = ${userId}
      UNION SELECT u.email, u.name FROM buzzy_company_people p JOIN "user" u ON u.id = p.owner_user_id
      WHERE p.member_user_id = ${userId} LIMIT 400`),
    rowsOf(() => sql<{ fact_key: string; label: string; value: string }>`SELECT fact_key, label, value FROM buzzy_company_facts WHERE user_id = ${userId} LIMIT 500`),
    getProfile(sql, userId).catch(() => null),
  ]);
  for (const u of users) { person(u.name); mail(u.email); }
  business(profile?.fields.business_name?.value);
  for (const c of companies) { business(c.name); site(c.website); }
  for (const c of contacts) {
    // A supplier or a customer is often a company; a name with a business word in it is kept whole.
    if (tokensOf(c.name).some((w) => isEveryday(w) && w.length > 3) || /\b(?:ltd|inc|llc|gmbh|&)/i.test(c.name)) business(c.name); else person(c.name);
    for (const [k, v] of Object.entries(asObject(c.contact))) {
      if (typeof v !== "string") continue;
      if (v.includes("@")) mail(v);
      else if (/address|city|town|street|location/i.test(k)) place(v);
      else if (/site|web|url/i.test(k)) site(v);
      else if (/phone|mobile|tel|handle|instagram|account/i.test(k)) put(other, v);
    }
  }
  for (const t of team) { if (t.name) person(t.name); mail(t.email); }
  for (const f of facts) {
    const k = `${f.fact_key} ${f.label}`;
    if (/address|city|town|street|location|area/i.test(k)) place(f.value);
    else if (/phone|mobile|tel\b/i.test(k)) put(other, f.value);
    else if (/mail/i.test(k)) mail(f.value);
    else if (/site|url|web/i.test(k)) site(f.value);
    else if (/owner|founder|contact name|staff/i.test(k) && tokensOf(f.value).length <= 4) person(f.value);
    else if (/business name|company name|^name\b/i.test(k)) business(f.value);
  }
  // Brand notes are sentences: the names in them are the words with a capital that don't start a sentence.
  const notes = (profile?.fields.brand_notes?.value ?? "").slice(0, 4000);
  for (const m of notes.matchAll(/(?<=[\p{L}\d,"'“] ["'“]?)\p{Lu}[\p{L}'’-]+(?: (?:& )?\p{Lu}[\p{L}'’-]+){0,3}/gu)) {
    const w = tokensOf(m[0]);
    if (w.every(isEveryday)) continue;
    business(m[0].replace(/['’]s$/, ""));
  }
  for (const m of notes.matchAll(/(?<![\w@])@[\w.]{3,40}/g)) put(other, m[0].slice(1).replace(/\.$/, ""));
  return { names: [...names], businesses: [...businesses], places: [...places], other: [...other] };
}

// ── what may leave ───────────────────────────────────────────────────────

type Kind = keyof Who;
interface Hit { from: number; to: number; kind: Kind }
/** The names by their first word, so that a long text and a thousand contacts are still quick. */
const books = new WeakMap<Who, Map<string, Array<{ parts: string[]; kind: Kind }>>>();
function bookOf(who: Who) {
  let book = books.get(who);
  if (!book) {
    book = new Map();
    const add = (parts: string[], kind: Kind) => { const at = book!.get(parts[0]!); if (at) at.push({ parts, kind }); else book!.set(parts[0]!, [{ parts, kind }]); };
    for (const kind of ["businesses", "names", "places", "other"] as const) {
      for (const name of who[kind]) {
        const parts = tokensOf(name);
        if (!parts.length) continue;
        add(parts, kind);
        // "Harbour Bread" is also harbourbread.example and @harbourbread.
        if (parts.length > 1 && parts.join("").length > 5) add([parts.join("")], kind);
      }
    }
    for (const list of book.values()) list.sort((a, b) => b.parts.length - a.parts.length);
    books.set(who, book);
  }
  return book;
}
function hitsIn(text: string, who: Who): Hit[] {
  const book = bookOf(who);
  if (!book.size) return [];
  const words = [...fold(text).matchAll(/[a-z0-9\u0080-\uffff]+/g)].map((m) => ({ w: m[0], from: m.index, to: m.index + m[0].length }));
  const hits: Hit[] = [];
  for (let i = 0; i < words.length; i++) {
    // No more than three signs between the words of one name: "Harbour & Bread", "harbour-bread".
    const found = book.get(words[i]!.w)?.find((n) => n.parts.every((p, k) => words[i + k]?.w === p && (k === 0 || words[i + k]!.from - words[i + k - 1]!.to <= 3)));
    if (!found) continue;
    hits.push({ from: words[i]!.from, to: words[i + found.parts.length - 1]!.to, kind: found.kind });
    i += found.parts.length - 1;
  }
  return hits;
}

/** A name right after a word for a person, on the same line: "my client Anna Petrov", "Mrs. Lee", "my name is Ana". "Ask a friend" and "Which one…" below it name nobody. */
const ROLE = "client|customer|boss|colleague|coworker|co-worker|friend|supplier|contractor|assistant|employee|manager|neighbou?r|tenant|landlord|patient|student|partner|wife|husband|son|daughter|brother|sister|mother|father|mom|mum|dad|uncle|aunt|cousin|girlfriend|boyfriend";
const CUE = new RegExp(`(?<![\\p{L}\\d])((?:[Mm]y|[Oo]ur|[Aa]|[Tt]he|[Hh]is|[Hh]er)[ \\t\\u00A0](?:${ROLE}),?[ \\t\\u00A0]|(?:[Mm]y\\sname\\sis|[Nn]amed|[Ss]igned,?|[Rr]egards,?|[Tt]his\\sis)\\s|(?:Mr|Mrs|Ms|Miss|Dr|Mme|Sr|Sra)\\.?[ \\t\\u00A0])(\\p{Lu}[\\p{Ll}'’]+(?:[ -]\\p{Lu}[\\p{L}'’]+){0,2})`, "gu");
const cued = (name: string) => tokensOf(name).some((w) => !isEveryday(w)) || tokensOf(name).length > 1 && !tokensOf(name).every(isEveryday);
const BORN = new RegExp(`\\b(?:born|dob|d\\.o\\.b|date of birth|birthda(?:y|te)|nee? le|naci)\\b[^.!?\\n]{0,20}?${DATE}`);

const SAYS: Record<Kind, string> = {
  names: "a name (yours or someone you know)", businesses: "your business's name or another one you work with",
  places: "a place that shows where you are", other: "a web address, email or number of yours",
};
const TOPIC_SAYS: Record<PrivateTopic, string> = {
  health: "something about health", religion: "something about religion", family: "something about family", politics: "something about politics",
  home: "something about your home", love: "something about love life", law: "something about trouble with the law", money_trouble: "something about money worries",
  identity: "a personal number or date of birth", secret: "a password, code or key",
};

/** Written with a capital, and nobody's name: what a card may well be about. */
const KNOWN_NAMES = new Set((
  "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december spring summer autumn fall winter " +
  "christmas easter halloween thanksgiving valentine valentines ramadan hanukkah diwali advent carnival eve year years day mothers fathers mother father black " +
  "english french german spanish italian portuguese dutch polish ukrainian russian arabic hebrew turkish greek chinese mandarin cantonese japanese korean hindi urdu bengali vietnamese thai swedish norwegian danish finnish czech romanian hungarian latin gaelic welsh irish scottish british american canadian australian european african asian indian mexican brazilian swiss austrian belgian nordic mediterranean " +
  "europe africa asia america canada australia germany austria switzerland france spain italy portugal netherlands belgium ireland britain england scotland wales kingdom united states poland ukraine sweden norway denmark finland greece turkey india china japan korea brazil mexico argentina zealand " +
  "hive hives beezilla beezillas honey drop drops zilla idea board boards markdown internet web wifi bluetooth roman gothic victorian baroque bauhaus " +
  "excel word powerpoint outlook onenote teams access sheets docs slides drive calendar gmail google microsoft office apple windows mac macos linux ubuntu android iphone ipad safari chrome firefox edge numbers keynote pages " +
  "photoshop illustrator indesign lightroom premiere acrobat adobe canva figma sketch affinity procreate gimp inkscape blender autocad sketchup fusion solidworks revit capcut davinci resolve audacity garageband ableton logic " +
  "instagram facebook whatsapp messenger threads tiktok youtube twitter linkedin pinterest reddit snapchat telegram discord slack zoom skype signal mastodon bluesky twitch spotify " +
  "shopify etsy ebay amazon paypal stripe square klarna woocommerce wordpress squarespace wix webflow weebly magento prestashop mailchimp hubspot salesforce zapier make airtable notion trello asana monday jira confluence basecamp clickup todoist evernote obsidian dropbox github gitlab bitbucket " +
  "quickbooks xero freshbooks sage datev lexware calendly typeform eventbrite booking airbnb uber tripadvisor yelp maps earth analytics ads search " +
  "openai chatgpt gpt claude anthropic gemini mistral llama deepseek qwen ollama copilot perplexity midjourney codex cursor hermes " +
  // What people own and make things with: "cut vinyl on my Cricut" lost the one word others would find it by.
  "cricut silhouette cameo glowforge epson canon brother sony samsung nikon polaroid logitech lenovo zebra dyson velcro tupperware sharpie mod podge pentel copic moleskine stabilo fiskars crayola ziploc vellum loom scrivener reaper tyvek prusa bambu ender dremel makita bosch dewalt ryobi festool singer janome bernina overlock kindle kobo wacom gopro dji garmin fitbit strava nintendo switch playstation xbox minecraft roblox fortnite pokemon steam unity unreal godot scratch " +
  "alexa siri sonos roomba thermomix kitchenaid nespresso crockpot ikea playmobil duplo macbook imac chromebook thinkpad airpods duolingo anki quizlet kahoot classroom moodle blackboard udemy coursera patreon substack gumroad kickstarter vinted depop poshmark craigslist kleinanzeigen aliexpress netflix audible ravelry " +
  "python javascript typescript java kotlin swift rust ruby php perl scala react vue angular svelte django flask rails laravel node docker kubernetes postgres mysql sqlite mongo redis arduino raspberry pi lego " +
  // Words a sentence begins with, when one stands inside another: for example "What do you have planned?" was held to name somebody called What.
  "what when where who whom whose why how which do does did is are was were can could would will should shall may might must have has had let lets please thanks thank hello hi hey dear here there this that these those it its he she we you they i me my your our their his her and but or so if then because as at by for from in of on to with without after before now today tomorrow yesterday not no yes maybe every each all some any more most less least both either neither only just even also still never always often sometimes once twice again " +
  "full half free next last total part step steps guide method recipe skill template checklist sheet newsletter report poster menu card " +
  // What stands on a button or a key: "press Save, then choose Export" named two people.
  "save export import file edit insert format view tool tools window print undo redo copy paste cut delete cancel apply done back finish settings preferences options share download upload layer layers crop resize filter brush text texts shape align group background canvas select close exit menu tab enter return shift ctrl control alt command option escape backspace lock function send reply forward search find replace zoom fit fill stroke merge center centre bold italic underline heading title subtitle column columns row rows cell cells chart insert duplicate rename publish post draft schedule preview " +
  "hour hours sale deco nouveau pepper regards sincerely sir madam attention warning tip tips example examples question questions answer answers summary introduction conclusion overview appendix contents deadline goal goals budget subject date time name address phone price amount quantity number notes note " +
  "comic sans times roman helvetica arial garamond georgia futura calibri verdana roboto montserrat inter kraft pantone letter legal god bible"
).split(/\s+/));
const GERMAN = /(?<!\p{L})(?:der|die|das|den|dem|des|und|für|mit|ein|eine|einen|einer|ist|nicht|auf|von|zum|zur|ich|wir|sie)(?!\p{L})/giu;
const known = (w: string): boolean => { const f = fold(w).replace(/'s$|'$/, ""); return KNOWN_NAMES.has(f) || KNOWN_NAMES.has(f.replace(/s$/, "")) || isEveryday(f); };
/**
 * First names and family names that are everyday words too. One of each side by side is somebody all the same: "Leave out what Jack Miller
 * still hasn't paid for" went up in a recipe, word for word, because "jack" and "miller" are in the dictionary.
 */
const FIRST = new Set("will mark art bill may june april august grant frank jack grace joy hope faith dawn ray gene chase chance miles pat drew sue rob bob max rose lily iris ivy ruby pearl crystal amber summer autumn sandy rusty rocky buddy angel sonny reed glen dale cliff brook heath christian jean martin robin holly hazel ginger jay roy dean carol penny tony terry jerry harry daisy violet olive".split(" "));
const NAMED_FOR_WORK = "smith miller taylor cooper turner walker fisher hunter mason potter baker cook carpenter gardener bishop knight parker porter harper butler carter weaver archer barber farmer foster marshall shepherd";
const BY_WORK = new Set(NAMED_FOR_WORK.split(" "));
const FAMILY = new Set((NAMED_FOR_WORK + " pope king young long short white brown green black gray grey wood woods field fields stone rivers banks bell ball love power sharp strong wise noble major sage lane reed brook forest martin price page hill rich rose frost fox wolf church cross bush").split(" "));
const COLOUR = new Set("white brown green black gray grey".split(" "));
/** With a capital in the middle of a sentence these are hardly ever anything else: "late invoices from Miller". */
const SURELY = new Set("smith miller taylor cooper turner walker fisher hunter potter jack frank grace martin jean bob".split(" "));
interface Word { w: string; at: number; big: boolean }
const wordsWithPlace = (s: string): Word[] => [...s.matchAll(/(?<![\p{L}\p{N}@#/_.-])[\p{L}\p{N}][\p{L}\p{N}'-]*/gu)].map((m) => ({ w: m[0], at: m.index, big: /^\p{Lu}(?=[\p{L}'-]*\p{Ll})/u.test(m[0]) }));
/** Every word has a capital: a title, or German. There a capital says nothing. */
function allCapitals(s: string, words: readonly Word[]): boolean {
  const long = words.slice(1).filter((x) => /^\p{L}{4,}/u.test(x.w)), big = long.filter((x) => x.big).length;
  return (big >= 2 && big >= long.length * 0.8) || (s.match(GERMAN)?.length ?? 0) >= 2;
}
/** Is this word and the next one somebody? "Jack Miller", "Miller & Cook". */
function twoTogether(s: string, x: Word, next: Word | undefined, title: boolean): boolean {
  if (!x.big || !next?.big || next.at - x.at - x.w.length > 3) return false;
  const [a, b] = [x.w, next.w].map((w) => fold(w).replace(/'s$/, "")) as [string, string];
  const and = s.slice(x.at + x.w.length, next.at).includes("&");
  if (and) return (FAMILY.has(a) || FAMILY.has(b)) && !(COLOUR.has(a) || COLOUR.has(b)) && !title;
  return FIRST.has(a) && (title || KNOWN_NAMES.has(a) ? BY_WORK.has(b) : FAMILY.has(b));
}
/**
 * Names nobody told BeeZilla about: "a better way to chase late invoices from Baxter & Sons". A capital in the middle of a
 * sentence, on a word that is neither an everyday one nor a month, a language or a well-known program, is somebody, a company
 * or a place. A guess, and wrong now and then: so it only makes BeeZilla say it once more in general words, before
 * something short goes out that the person may not have read. Where every word has a capital (a title, German) it can't tell.
 */
export function namesIn(text: string): string[] {
  const t = String(text ?? "").normalize("NFC").replace(/[’‘]/g, "'");
  const out = new Set<string>();
  for (const p of pieces(t)) {
    const s = t.slice(p.from, p.to), words = wordsWithPlace(s), title = allCapitals(s, words);
    // "Mrs Baker cancelled twice": nobody says that of a baker.
    words.forEach((x, i) => { if (/^(?:Mr|Mrs|Ms|Miss|Dr)$/.test(x.w) && words[i + 1]?.big && words[i + 1]!.at - x.at - x.w.length <= 2) out.add(words[i + 1]!.w.replace(/'s$/, "")); });
    words.forEach((x, i) => { if (twoTogether(s, x, words[i + 1], title)) for (const y of [x, words[i + 1]!]) out.add(y.w.replace(/'s$/, "")); });
    if (title) continue;
    words.forEach((x, i) => {
      const sure = x.big && SURELY.has(fold(x.w).replace(/'s$/, ""));
      if (!x.big || (known(x.w) && !sure)) return;
      const before = t.slice(p.from, p.from + x.at);
      const starts = i === 0 || /(?:[:;–—•*#\n]|^\s*\d+[.)])\s*["'“(]*$/.test(before)
        // A whole sentence in quotes begins with a capital like any other.
        || (/["“„«]\s*$/.test(before) && /^[^"”“»]*\s[^"”“»]*\s[^"”“»]*["”“»]/.test(t.slice(p.from + x.at, p.to)));
      // At the start of a sentence every word has a capital. Two in a row are a name all the same: "Priya Raman wants…".
      const next = words[i + 1];
      if (!starts || (!sure && next?.big && !known(next.w) && next.at - x.at - x.w.length <= 3)) out.add(x.w.replace(/'s$/, ""));
    });
  }
  return [...out];
}
/** What is said of somebody: "Rose still owes us", "Jack's order". "Rose petals" and "Mark the price" aren't. */
const OF_SOMEBODY = /^(?:'s|\s(?:still|hasn't|hadn't|owes|owed|didn't|never|always|paid|pays|said|says|wants|wanted|ordered|cancelled|canceled|has paid|isn't paying)\b)/;
/**
 * Words that may be a name where nobody can tell: in a line where every word has a capital ("Compare Baxter Prices"), and at the start of a
 * sentence ("Baxter still owes for March", "Miller hasn't paid"). The person can.
 */
export function maybeNames(text: string): string[] {
  const t = String(text ?? "").normalize("NFC").replace(/[’‘]/g, "'");
  return [...new Set([...namesIn(t), ...pieces(t).flatMap((p) => {
    const s = t.slice(p.from, p.to), words = wordsWithPlace(s), first = words[0];
    const w = first ? fold(first.w).replace(/'s$/, "") : "", behind = first ? (/'s$/.exec(first.w)?.[0] ?? "") + s.slice(first.at + first.w.length) : "";
    const starts = first && /^\p{Lu}\p{L}{2,}/u.test(first.w) && (!known(first.w) || FIRST.has(w) || FAMILY.has(w)) && OF_SOMEBODY.test(behind) ? [first.w.replace(/'s$/, "")] : [];
    if (starts.length) return starts;
    // In a line of two or three words there is no telling either.
    return allCapitals(s, words) || (words.length <= 3 && words.filter((x) => x.big).length > 1) ? words.filter((x) => x.big && !known(x.w)).map((x) => x.w.replace(/'s$/, "")) : [];
  })])];
}

/** May these words leave? `found` says what has to come out, in words a person understands ("your business's name"). */
export function safeToSend(text: string, who: Who): { ok: boolean; found: string[] } {
  const t = String(text ?? "").normalize("NFC");
  const found = new Set<string>();
  for (const h of hitsIn(t, who)) found.add(SAYS[h.kind]);
  for (const g of giveaways(t)) found.add(g);
  for (const m of t.matchAll(CUE)) if (cued(m[2]!)) { found.add("a person's name"); break; }
  if (/born|birth|\bdob\b|d\.o\.b|naci|né/i.test(t) && pieces(t).some((p) => BORN.test(fold(t.slice(p.from, p.to))))) found.add(TOPIC_SAYS.identity);
  for (const f of privateInText(t)) found.add(TOPIC_SAYS[f.topic]);
  return { ok: found.size === 0, found: [...found] };
}

const NEUTRAL: Record<Kind, string> = { names: "someone", businesses: "your business", places: "a town", other: "a contact detail" };

/** The text with names swapped for neutral words ("your business", "a client", "a town"). Check safeToSend again after it. */
export function makeGeneral(text: string, who: Who): string {
  let t = String(text ?? "").normalize("NFC");
  if (!t) return t;
  // Addresses first: a name inside an email would otherwise leave half of it standing.
  t = t.replace(/(?<![\w.+-])[\w.+-]{1,80}@[\w-]{1,80}(?:\.[\w-]{1,40}){1,5}/g, "an email address");
  // "my client Anna Petrov" needs only the first two words.
  t = t.replace(CUE, (all: string, cue: string, name: string) => {
    if (!cued(name)) return all;
    const kept = cue.replace(/,?\s$/, "");
    if (/^(?:mr|mrs|ms|miss|dr|mme|sr|sra)\b/i.test(kept)) return "someone";
    if (/client|customer/i.test(kept)) return /^[A-Z]/.test(kept) ? "A client" : "a client";
    return /name\sis|named|signed|regards|this\sis/i.test(kept) ? kept + " someone" : kept;
  });
  let out = "";
  let at = 0;
  for (const h of hitsIn(t, who)) {
    let from = h.from;
    let put = NEUTRAL[h.kind];
    // "the Harbour Bread menu": the small word before it goes too.
    const small = /(?:^|[\s("“])((?:the|a|an|my|our)\s)$/i.exec(t.slice(Math.max(at, from - 6), from));
    if (small && h.kind !== "names") from -= small[1]!.length;
    let before = t.slice(at, from);
    // "Anna and Petrov Anna": the same neutral words twice in a row say no more than once.
    if (out.endsWith(put) && /^[\s,&-]{0,3}$/.test(before)) { at = h.to; continue; }
    if (h.kind === "other") before = before.replace(/(?:https?:\/\/)?(?:www\.)?@?$/, "");
    const starts = /(?:^|[.!?\n]\s*)$/.test((out + before).slice(-4)) || !(out + before).trim();
    if (starts) put = put[0]!.toUpperCase() + put.slice(1);
    out += before + put;
    at = h.to;
    // The rest of a web address says as much as its name.
    if (h.kind === "other" || h.kind === "businesses") at += /^(?:\.[a-z]{2,6}\b)?(?:\/[^\s)"”]{0,200})?/i.exec(t.slice(at, at + 210))![0].length;
  }
  return out + t.slice(at);
}

const CONTACT = /\b(?:an email address|a contact detail)\b/gi;
const SAYS_NOTHING = /\bname(?:'s| is| was)? (?:someone|your business)\b|\b(?:i am|i'm|we are|we're|this is|named|called|signed|regards),? (?:someone|your business)\b|\b(?:is|are|am|live|lives|based|located) (?:at|in|on|near) (?:a town|your business)\b/i;
/**
 * Does a sentence say nothing any more, now that makeGeneral took the names out? "My name is someone and my workshop is at
 * a contact detail" went to strangers like that in a real run. Such a sentence is better left out.
 */
export function leavesNonsense(before: string, after: string): boolean {
  if (before === after) return false;
  return (after.match(CONTACT)?.length ?? 0) > (before.match(CONTACT)?.length ?? 0) || (SAYS_NOTHING.test(after) && !SAYS_NOTHING.test(before));
}
