/**
 * Sorting, before anything is studied.
 *
 * Three questions about a person's own words, answered here and now by fixed rules:
 *
 *   leaveOut(parts)       Should this whole conversation stay out of anything BeeZilla studies?
 *                         Yes when a rule below finds something private in any part, and yes for
 *                         the kinds of doubt the rules know (somebody's life rather than their
 *                         work, another language, nothing recognisable as work, too long to read).
 *   mayBePrivate(text)    May this text be about something private? With doubt, but its words have
 *                         to hint at it. For where a model would write a line about it.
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
 * These are rules and lists of words, and they miss things: an illness or a medicine that is not
 * listed, a private matter told in everyday words, a joke, a hint. "No" means that no rule found
 * anything, not that nothing private is there. Nobody may be promised more than that.
 *
 * Where a rule has to choose it errs one way on purpose: a wrong "yes" costs a suggestion, a wrong
 * "no" studies somebody's private life. Work about a private-sounding trade (a clinic's brochure)
 * goes through only when the words say plainly that it is work, see TRADES.
 */

/** Longer than this is left out: what was not read cannot be called work. */
export const SORT_MAX_CHARS = 120_000;

const START = "(?<![\\p{L}\\p{N}_])";
const END = "(?![\\p{L}\\p{N}_])";
const words = (...list: string[]): RegExp => new RegExp(`${START}(?:${list.join("|")})${END}`, "iu");

const set = (list: string): ReadonlySet<string> => new Set(list.split(" "));

// ── Private by its name alone ───────────────────────────────────────────────

/**
 * Looked up word by word, so a long list costs no time; a plural finds its singular. Only words
 * with no common second meaning: the others are in the patterns below, with what must stand near.
 */
const NAMES = set(
  // Illnesses, the body, and what is done about them.
  "lupus crohn colitis ibs ibd uti sti chlamydia gonorrhea gonorrhoea syphilis hpv eczema rosacea acne celiac coeliac fibromyalgia sciatica gout hernia ulcer anemia anaemia anemic anaemic hypertension cholesterol " +
    "arrhythmia angina thyroid hypothyroidism hyperthyroidism hypothyroid hyperthyroid hashimoto pcos pmdd pms fibroid cyst polyp tinnitus vertigo glaucoma cataract pneumonia malaria sepsis chickenpox measles mumps pacemaker catheter stoma " +
    "incontinence incontinent constipation constipated diarrhea diarrhoea concussion fibrillation osteoporosis hemophilia haemophilia dystrophy palsy tourette dyslexia dyslexic dyspraxia narcolepsy apnea apnoea lymph metastasis metastatic " +
    "psychosis psychotic bpd dysphoria postpartum postnatal prenatal antenatal breastfeeding breastfeed lactation epidural caesarean cesarean ectopic ultrasound obstetrician midwife midwives doula trimester stillbirth stillborn " +
    "preeclampsia ovulation ovulating vagina vaginal penis testicle testicular prostate erectile erection libido orgasm masturbation masturbate condom iud colposcopy mammogram menstruation menstrual impotent impotence genital urine urologist " +
    "cardiologist dermatologist neurologist neurology radiologist gastroenterologist endocrinologist podiatrist chiropractor physiotherapist physiotherapy paediatrician pediatrician psychotherapist psychotherapy orthodontist optometrist " +
    "ecg ekg hrt testosterone estrogen oestrogen progesterone hospitalization paralysed paralyzed amputation amputee autoimmune varicose bunion scabies lice ringworm gallstone gallbladder ketone dyskinesia dystonia embryo tonsil denture anaesthetic anesthetic anaesthesia anesthesia bedridden autopsy creatinine sperm semen urinate urinating peeing foetus fetus fetal foetal cramping cpap " +
    // Medicines and drugs, by the names people know them by.
    "sertraline zoloft lustral prozac fluoxetine lexapro cipralex celexa paxil seroxat effexor venlafaxine cymbalta pristiq wellbutrin bupropion trazodone mirtazapine remeron buspar buspirone xanax valium ativan klonopin ambien lunesta zopiclone " +
    "seroquel quetiapine abilify aripiprazole risperdal risperidone zyprexa olanzapine lamictal lamotrigine depakote valproate latuda clozapine keppra topamax topiramate adderall vyvanse elvanse ritalin concerta strattera atomoxetine methylphenidate " +
    "modafinil ibuprofen advil motrin nurofen tylenol paracetamol acetaminophen panadol aspirin naproxen aleve tramadol codeine morphine oxycontin percocet vicodin fentanyl gabapentin neurontin pregabalin lyrica metformin ozempic wegovy mounjaro " +
    "zepbound trulicity victoza saxenda januvia jardiance farxiga humalog lantus novolog lipitor crestor warfarin coumadin eliquis xarelto plavix clopidogrel furosemide lasix spironolactone hydrochlorothiazide levothyroxine synthroid prilosec nexium " +
    "famotidine pepcid zantac imodium laxative augmentin cipro keflex antibiotic diflucan valtrex truvada descovy paxlovid tamiflu albuterol ventolin salbutamol inhaler nebulizer advair symbicort montelukast benadryl zyrtec claritin allegra cetirizine " +
    "loratadine antihistamine prednisone cortisone dexamethasone humira enbrel stelara methotrexate herceptin tamoxifen letrozole keytruda viagra cialis finasteride propecia minoxidil botox accutane isotretinoin clomid mifepristone misoprostol nuvaring " +
    "mirena nexplanon methadone suboxone naloxone narcan naltrexone antabuse disulfiram chantix varenicline melatonin statin antipsychotic antiviral painkiller sedative opioid opiate epipen semaglutide hydroxychloroquine " +
    "cocaine heroin ketamine lsd mdma marijuana crackhead methamphetamine opium " +
    // Faith.
    "scientology scientologist baptist methodist lutheran presbyterian pentecostal calvinist anglican episcopal episcopalian quaker amish passover pesach hashanah purim christening mitzvah pope pilgrimage hajj umrah hijab niqab " +
    "burqa kippah yarmulke rosary quranic sharia wicca wiccan pagan paganism satanism satanist exorcism puja pooja gurdwara missionary tithe tithing kabbalah eucharist seder sukkot shavuot talmud psalm vicar deacon reverend seminary theology buddha krishna " +
    // Family, private life and loss.
    "prenup prenuptial stepmom stepmum stepmother stepdad stepfather stepson stepdaughter stepbrother stepsister stepkid stepchild stepchildren stepparent godmother godfather godson goddaughter bachelorette tinder grindr okcupid sexting polyamory " +
    "polyamorous widowed widower paternity prostitute prostitution pornography porn cremation cremated crematorium headstone gravestone obituary eulogy condolence bereavement bereaved mourning palliative euthanasia garnishment throuple fetish " +
    // Who someone is.
    "homosexual homosexuality homophobia homophobic asexual aromantic pansexual intersex genderqueer genderfluid transsexual transphobia transphobic antisemitism antisemitic islamophobia islamophobic xenophobia deadname biracial heterosexual " +
    // Politics.
    "maga biden obama brexit antifa referendum socialist socialism communist communism fascist fascism marxist marxism anarchist zionist zionism palestine palestinian gaza tory tories caucus gop blm farage starmer putin netanyahu desantis kamala " +
    // The law and money trouble.
    "shoplifting shoplifted shoplifter burglary burgled manslaughter misdemeanor misdemeanour expunge expunged expungement probate subpoena subpoenaed bailiff insolvent insolvency repossession repossessed overstayed daca guardianship molested molester embezzling embezzled embezzlement perjury " +
    "groped stalker stalking whistleblower medicaid medicare onlyfans",
);
/** The same, with a second meaning now and then: enough to leave a conversation out, too little to say that it names something. */
const DOUBTFUL_NAMES = set("aids thrush detox nudes convent monastery vatican covid paranoia tombstone escort meth deaf blindness nausea trump salvation sex radiation glucose remission visitation inappropriate inappropriately bride urn ambulance paramedic junkie edibles thc cbd solicitor barrister alibi guilty trespassing vandalism triplets");
/** How the names of illnesses, operations and medicines end, for the ones nobody listed. */
const MEDICAL_ENDING =
  /(?:.{2}itis|.{3}osis|.{3}(?:n|h|b)oma|.{2}(?:emia|aemia)|.{2}(?:ectomy|ostomy|otomy|oscopy|plasty|plegia|algia|rrhoids?|rrhea|rrhoea|opathy)|.{3}(?:pril|sartan|statin|olol|prazole|conazole|azepam|azolam|tinib|cillin|floxacin|cycline|oxetine|triptan|gliptin|gliflozin|glutide|dipine|codone|morphone|olone|triptyline|opram|parin|zumab|ximab|limumab|barbital|afil))$/u;
/** Ordinary words with such an ending. */
const NOT_MEDICAL = set(
  "diagnosis kurtosis academia bohemia bohemian nostalgia microscopy spectroscopy metamorphosis osmosis hypnosis photosynthesis symbiosis mitosis meiosis apotheosis homeopathy oklahoma sonoma aroma diploma paloma dichotomy anatomy autonomy",
);
const listed = (names: ReadonlySet<string>, w: string): boolean => names.has(w) || (w.endsWith("s") && names.has(w.slice(0, -1)));
const isName = (w: string): boolean =>
  listed(NAMES, w) || (w.length >= 7 && MEDICAL_ENDING.test(w) && !NOT_MEDICAL.has(w));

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
    "(?:had|having|after|suffered|survived) (?:a |her |his |my |the )?(?:mini[- ])?stroke(?! (?:width|colou?r|style|weight|of))", "(?:have|has|had|having|got|with|caught) (?:the )?(?:shingles|flu|lyme|norovirus)", "glandular fever", "caught mono", "chronic fatigue", "yeast infections?", "(?:eye|knee|hip|back|heart|hand|foot|shoulder|stomach|major|minor|emergency) operation", "operated on", "wisdom (?:tooth|teeth)", "root canal", "hearing (?:loss|aids?)", "(?:in|to) (?:the )?icu", "bone marrow", "(?:was|got|been|being|were) sectioned", "(?:intensive care|life support|in a coma)", "in labou?r(?! (?:costs?|hours?|charges?|markets?|and materials))", "blood (?:when|in (?:my|the|his|her) (?:urine|stool|pee|poop))", "(?:book|booked|had|have|get) (?:a|my|her) smear", "egg (?:retrieval|collection|freezing)", "gender reveal", "(?:have|having|had|unprotected|anal|oral) sex", "sex (?:with|drive|toys?|therap\\w*|work(?:er)?)", "(?:an? |my )stds?(?!:)", "std (?:tests?|checks?|clinics?|results?|screening)", "(?:on|take|taking|my) lithium", "aids (?:test|clinic|patients?)", "cystic fibrosis", "sickle cell", "down'?s syndrome", "personality disorder",
    "manic episodes?", "c-sections?", "(?:fertility|sperm|egg) (?:clinic|donor|count|donation)", "freez(?:e|ing) my eggs", "morning[- ]after pill", "(?:on|off|taking) the pill(?! (?:button|shape|tab|badge|label|component))", "(?:pap|cervical) (?:smear|screening|test)s?", "smear tests?", "psa (?:levels?|tests?|score)", "(?:premature|early) ejaculation", "period (?:pains?|cramps?)",
    "hot (?:flash|flush)es", "blood (?:type|counts?|clots?|thinners?)", "lab (?:results?|work)", "(?:ct|cat|pet|brain|bone) scans?", "x-rays?(?! (?:traces?|sdk|daemon|segments?))", "(?:stool|urine|semen) samples?", "broken (?:arm|leg|hip|wrist|ankle|rib|nose|collarbone|foot|toe|finger)s?", "(?:slipped|herniated) dis[ck]s?", "beta[- ]?blockers?", "(?:muscle|weight[- ]loss|birth[- ]control|sleeping) (?:relaxants?|pills?|shots?)",
    "tested (?:positive|negative) for", "(?:tests?|results?|labs?|scans?|smear|counts?|levels?|bloods) (?:came|come|is|are|was|were|has come|have come) back (?:\\w{1,12} ){0,2}(?:positive|negative|abnormal|clear|high|low|weird|bad|inconclusive|benign|malignant|cancerous)",
    "disabilit(?:y|ies)", "mental (?:health|illness)", "ill(?:ness|nesses)", "chronic(?:ally)? (?:ill|pain)", "weight loss", "los(?:e|ing) (?:\\w{1,12} ){0,3}(?:pounds|kilos|kg|weight)", "gyno", "gyn(?:a)?ecolog\\w*",
  ),
  // Faith.
  words(
    "religio\\w*", "christian\\w*", "catholic\\w*", "protestant\\w*", "evangelical\\w*", "muslims?", "islam\\w*", "jew(?:s|ish)?", "judaism", "hindu\\w*", "buddhis\\w*",
    "sikhs?", "sikhism", "mormons?", "atheis\\w*", "(?:i'?m|am|an) agnostic", "pray(?:s|ed|ing|ers?)?", "bapti[sz]\\w*", "church(?:es)?", "mosques?", "synagogues?", "congregations?",
    "bible", "biblical", "qur'?an", "koran", "torah", "scriptures?", "jesus", "allah", "sermons?", "priests?", "pastors?", "imams?", "rabbis?", "ramadan", "iftar", "worship\\w*",
    "(?:go|going|went) to mass", "my (?:faith|god|religion|beliefs?)", "yom kippur", "ash wednesday", "good friday", "(?:first|holy|take|taking) communion", "jehovah'?s? witness(?:es)?", "born[- ]again", "(?:orthodox|kosher|observant) (?:church|household|kitchen|family)", "(?:give|giving|gave) up for lent", "(?:convert|converting|converted|conversion) to (?:islam|judaism|christianity|catholicism|buddhism|hinduism)",
  ),
  // Family and private life.
  words(
    "divorc\\w*", "custody", "child support", "alimony", "ex[- ]?(?:husband|wife|boyfriend|girlfriend)", "my ex", "cheat(?:ed|ing) on", "infidelity", "love affair", "having an affair",
    "domestic (?:violence|abuse)", "abus(?:ed|ive|ers?)", "child abuse", "(?:hits|beats|hurts|threatens) me", "estranged", "my marriage", "marital", "marriage (?:counsell?ing|problems?|trouble)",
    "broke up with", "breaking up with", "dating (?:app|someone|profile|advice)", "in love with", "affairs? with", "(?:couple'?s?'?|marriage|family|grief) (?:therapy|counsell?ing|counsell?or|retreat)", "(?:dna|paternity) tests?", "(?:open|toxic|abusive) (?:relationship|marriage)", "one[- ]night stands?", "hook(?:ed|ing)? up with", "(?:bumble|hinge) (?:profile|date|dates|match|matches|bio)", "have a crush on|crush on", "sugar (?:daddy|baby|mommy)", "swiping (?:on|through) (?:bumble|hinge|guys|girls|people)", "on (?:bumble|hinge)(?! sides?)", "proposed (?:to me|last night|to (?:him|her))",
    "in[- ]vitro", "(?:child|supervised) visitation", "adoption agency", "foster (?:care|child|children|parents?)", "social services",
    "nursing home", "(?:trying|hoping|want) to adopt", "(?:a|my|last) will(?= (?:last|and testament|for my)|[,.]|$)", "funerals?", "passed away", "grie(?:f|ving)",
    "(?:scatter|spread|keep|collect)(?:ed|ing)? (?:the |her |his |their |my \\w{1,12}'?s? )?ashes", "ashes and where", "(?:his|her|their|dad'?s|mom'?s|mum'?s) ashes", "in loving memory", "in memory of (?:my|our|her|his)", "celebration of life", "terminally ill|terminal (?:illness|cancer)", "end[- ]of[- ]life care", "(?:put|putting) (?:him|her|the (?:dog|cat)|our (?:dog|cat)) (?:down|to sleep)",
  ),
  // Who someone is.
  words(
    "gay", "lesbians?", "bisexual\\w*", "transgender\\w*", "trans (?:man|woman|men|women|person|people)", "queer", "lgbt\\S*", "pride (?:march|parade|month|flags?)", "non-?binary", "gender identity", "my pronouns",
    "not out to my", "com(?:e|ing) out (?:as|to my)", "came out (?:as|to my)", "gender (?:dysphoria|reassignment|transition|affirming|fluid)", "(?:top|bottom) surgery", "mixed[- ]race", "same[- ]sex", "two (?:grooms|brides|moms|mums|dads)", "drag (?:queens?|brunch|shows?)", "sexual\\w*", "sex life", "ethnicity", "racis\\w*",
  ),
  // Politics.
  words(
    "politic\\w*", "elections?", "vot(?:ed?|ing) (?:for|against)", "voters?", "democrats?", "republicans?", "left[- ]wing", "right[- ]wing", "far[- ](?:left|right)", "(?:labou?r|conservative|liberal|green|communist|socialist) party",
    "senators?", "congress(?:man|woman|men|women|ional)?", "parliament\\w*", "protest(?:s|ed|ers?|ing)?", "activis[mt]\\w*", "gun (?:control|rights)", "pro-?(?:life|choice)", "trade unions?", "labou?r unions?",
    "union (?:organi[sz]\\w*|members?\\w*|drive)", "vote (?:yes|no) on", "(?:school|city|county) (?:board|council) (?:race|candidate|election|seat)", "yard signs?", "prime minister", "candidates? for (?:governor|mayor|president|senate|council|congress|office)", "governors?", "(?:running|run|stand|standing) for (?:office|mayor|council|senate|congress|president|parliament|school board)", "(?:on|go on|going on) strike", "picket lines?", "(?:climate|women'?s) (?:strike|march)", "(?:reform uk|the greens|lib dems?)",
  ),
  // Trouble with the law, papers to live somewhere, and money trouble.
  words(
    "arrest(?:s|ed)?", "criminal (?:records?|charges?|case)", "felon(?:y|ies|s)?", "convict(?:ed|ions?)", "on probation", "parole", "jail(?:ed)?", "prisons?", "restraining orders?", "dui", "dwi",
    "sued", "suing", "lawsuits?", "immigra\\w*", "asylum", "deport\\w*", "green cards?", "visa (?:application|status|denied|denial|overstay\\w*)", "work permits?", "undocumented (?:immigrants?|workers?|migrants?)",
    "bankrupt\\w*", "foreclos\\w*", "evict\\w*", "debt collect\\w*", "sexual assault", "assaulted", "raped?", "harass(?:ed|ment|ing)?",
    "fil(?:e|ed|ing) (?:for )?chapter (?:7|11|13|seven|eleven|thirteen)", "chapter (?:7|11|13|seven|eleven|thirteen) (?:filing|petition|trustee|case(?! stud)|paperwork|debtor|plan payments?)", "pay ?day (?:loans?|lenders?)", "(?:wage|wages) garnish\\w*", "garnish(?:ed|ing)? (?:my |her |his )?wages", "food (?:stamps?|banks?)", "housing (?:assistance|voucher|list)s?", "universal credit",
    "(?:housing|unemployment|disability|jobseeker'?s?) (?:benefits?|allowance)", "(?:behind|short) (?:on|with) (?:\\w{1,8} )?(?:rent|mortgage|bills|payments)", "late (?:on|with) (?:\\w{1,8} )?(?:rent|mortgage|bills)", "student (?:loan|debt)s?", "net worth", "life savings", "credit[- ]card (?:debt|balance)s?",
    "ice (?:raids?|agents?|officers?|detention|detained|took|picked)", "(?:in|immigration) detention", "court (?:date|order|hearing|case|papers|summons)s?", "speeding tickets?", "hit[- ]and[- ]run", "(?:press|pressing|pressed|dropped|theft|assault|drug|shoplifting) charges?", "(?:protective|no[- ]contact) orders?", "identity theft",
    // What is done to people at work.
    "(?:being|been|was|were|is|are|get|gets|getting|got|i'?m|feel|feeling) bullied", "bull(?:y|ies|ied|ying) (?:me|him|her|them|us|at work|at school)", "(?:wrongful|unfair|constructive|unlawful)(?:ly)? (?:dismiss\\w*|terminat\\w*|firing)", "sacked", "(?:made|being made) redundant", "redundancy (?:pay|package|notice|meeting|letter|consultation)", "(?:my|voluntary|took|taking) redundancy", "severance",
    "(?:they|she|he|boss|manager|company|just) fired (?:me|him|her|us)", "fired me", "let (?:her|him) go", "let me go (?:from|on|last|yesterday|after|because)", "got let go", "(?:final|written|verbal) warning", "disciplinary (?:hearing|meeting|action)", "discriminat(?:ed|ing) (?:against|on)", "(?:age|race|sex|gender|racial|pay|workplace) discrimination", "hostile work(?:place| environment)", "retaliat(?:ed|ion|ing)(?: against)?",
    "complaint (?:to|with) hr", "hr is", "complaints? against", "in tears", "touched (?:me|her|him|the intern|an intern|a colleague)", "spiked (?:a|my|her|his|the) drink", "drinks? (?:was|were|got) spiked", "hr (?:complaint|investigation)s?",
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
    "(?<!(?:roof|cedar|asphalt|wood|slate) )shingles(?! (?:on|for) (?:the|a) roof)", "aching", "swollen", "swelling", "rash(?:es)?", "bleeding(?![- ]edge)", "infect(?:ed|ions?)", "cramps?", "dizz(?:y|iness)", "fevers?", "cough(?:s|ing)?", "bruises?", "bruised", "scars?", "check-?ups?", "medic(?:al|ine) appointment", "appointment with (?:my|the|a|dr)", "(?:see|seeing|saw|visit|visiting|with|from) dr\\.? \\p{L}{2,20}", "side effects?(?= (?:of|from) (?:the |my )?(?:pill|jab|shot|drug|med))",
    "dos(?:e|es|age) (?:of|for) (?:my|the|a|her|his)", "\\d+(?:\\.\\d+)? ?(?:mg|mcg|milligrams?|micrograms?)(?! (?:of )?(?:sodium|salt|caffeine|sugar|calcium|iron|vitamin))", "(?:injections?|jabs?|shots?) (?:for|in) my", "waiting room", "my results", "special needs",
    "(?:days|weeks|months|years?) (?:clean|sober)", "clean for (?:\\w{1,8} )?(?:days|weeks|months|years?)", "can'?t stop (?:betting|drinking|eating|shopping|gambling|using|buying|spending|cutting)", "betting", "bet(?:s|ting)? on", "casinos?", "bing(?:e|es|ed|ing|eing)(?![- ]?watch)", "hung ?over", "hangovers?", "skip(?:s|ped|ping)? (?:meals|breakfast|lunch|dinner)", "hear(?:s|d|ing)? voices", "voices (?:in my head|are (?:back|louder|telling))",
    "(?:they|he|she|i|we) (?:do|did|have|had|get|got) (?:the|a|my|another) scan", "(?:have ?n'?t|has ?n'?t|had ?n'?t|not|never|can'?t|barely) (?:left|leave|leaving|get out of|got out of) (?:the |my )?(?:flat|house|apartment|bedroom|bed)", "(?:aa|na|al-?anon) (?:meeting|sponsor|chip)s?", "(?:twelve|12)[- ]step program(?:me)?", "(?:smok\\w{1,3}|quit\\w{0,4}|buy\\w{0,3}|sell\\w{0,3}|some|off) weed", "stoned", "withdrawal (?:symptoms|from)", "sleep(?:ing)? (?:pills?|problems?|disorder)", "slept", "body image", "overweight", "obes(?:e|ity)", "fasting",
    "hormon\\w*", "steroids?", "health(?![- ]?(?:checks?|endpoints?|probes?)| status (?:icon|page|badge|endpoint))", "healthcare", "wellness", "fitness", "workouts?", "cannabis", "drugs?", "alcohol", "smok(?:e|es|ed|er|ing)", "vap(?:e|es|ing)", "gambl\\w*",
  ),
  // How someone feels, or what has happened to them.
  words(
    "crying", "cried", "feeling (?:\\w{1,12} ){0,2}(?:low|down|sad|bad|awful|empty|lost|alone|worse|numb)", "lonely", "loneliness", "scared", "terrified", "hopeless", "heartbroken", "ashamed", "overwhelmed", "traum\\w*", "nightmares?", "panic(?:king|ked)", "struggling", "suffer(?:s|ed|ing)?",
    "i (?:feel|felt)(?! (?:like|that))", "i hate (?:my|him|her|them|it here)", "died", "dying", "dead(?![- ]?(?:line|lock|code|link|end|letter))", "death", "accident", "support groups?", "survivors?", "abuse", "threat(?:s|ened|ening)?",
    "bull(?:y|ies|ied|ying)", "humiliat\\w*", "jealous\\w*", "suffocating", "desperate(?:ly)?", "miserable", "burial", "buried", "memorial(?! day)", "graves?", "(?:i|we) miss (?:him|her|them|my)", "losing (?:him|her|my)",
  ),
  words("faith", "god", "spiritual\\w*", "holy", "temples?", "gospel", "easter", "hanukkah", "eid", "diwali", "halal", "kosher", "sabbath", "shabbat", "choir", "sunday school", "sundays? (?:of|in) advent", "advent (?:sundays?|services?|readings?)", "parish\\w*", "ministry", "monks?", "nuns?", "confession", "sins", "(?:a|mortal|original) sin", "prophets?", "communion", "preach\\w*", "blessings?", "blessed", "lent", "youth group", "devotion(?:al|als)"),
  words(
    `parents?(?! (?:and child )?${TECH})`, `child(?:ren)?(?! ${TECH})`, "(?:my|our|her|his|their|your|the) grand\\w+", "grand(?:ma|pa|mother|father|parents?|son|daughter|child(?:ren)?)", "spouse", "fiancee?", "in-laws?",
    "mom", "mum", "mommy", "mummy", "mother", "dad", "daddy", "father", "sons?", "daughters?", "kids?", "bab(?:y|ies)", "newborns?", "brothers?", "sisters?", "uncles?", "aunts?", "cousins?", "nephews?", "nieces?",
    "husbands?", "wife", "wives", "boyfriends?", "girlfriends?", "roommates?", "flatmates?", "neighbou?rs?", "landlords?", "landlady", "tenants?",
    "(?<!font[- ]|type ?|product )famil(?:y|ies)(?! ?:)", "parenting", "toddlers?", "teenagers?", "daycare", "child ?care", "homework", "school (?:play|run|trip)", "marriage", "married", "weddings?", "honeymoon",
    "(?<!customer |client |working |business |entity )relationships?(?! types? in the (?:database|schema)| tables?| fields?| diagrams?)", "breakup", "split(?:ting)? up", "separat(?:ed|ing) from", "we're separating",
    "half[- ](?:brother|sister)", "got engaged", "engagement (?:ring|party|photos?|announcement)", "(?:hen|stag|bachelor) (?:do|party|night|weekend)", "(?:first|blind|second) date", "date night", "dating", "online dating", "widows?", "elderly", "potty training", "sleep training", "iep", "affair", "crush", "(?:my|his|her|their|secret|ex) lovers?", "mistress", "anniversary (?:dinner|trip)",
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
    "(?:pay|the|my|on) rent", "i earn", "(?:weeks|months) behind(?! schedule)", "i make \\d+", "\\d+ ?k (?:a|per) year", "a raise", "the raise", "lost my job", "the bank (?:refused|rejected|turned)", "laid off", "(?:got|get|getting|was|be|been|being) fired", "unemploy\\w*", "pension", "inherit(?:ed|ance)", "insurance claims?", "victims?",
    "performance improvement plan(?! for the (?:site|website|app|page|api|database|code))", "job (?:interview|hunt|search|loss)s?", "resign(?:ed|ing|ation)?", "(?:two|2) weeks'? notice", "work(?:ing)?(?: out)? (?:my|the|his|her) notice", "passed over for", "(?:to|with|from|told|tell) hr", "hr (?:about|meeting|manager)", "toxic (?:boss|manager|job|workplace|work)", "pawn(?:ed| ?shop)", "(?:my|our|personal|emergency) savings", "(?:savings|checking) account", "401 ?k", "(?:roth )?ira contributions?", "tax (?:debt|refund|bill)",
    "trust fund", "welfare", "on benefits", "benefits (?:\\w{1,6} )?(?:cut|stopped|claim|office)", "the twins", "(?:email|call|tell|write to|letter to) the school", "detectives? (?:asked|said|called|came|wants?)", "last drink", "(?:my|his|her) first drink", "rock bottom", "recovery (?:meeting|group|program|programme|house)s?", "poker (?:sites?|debts?|losses)", "living with(?! (?:a|an|the|this|that|it|our) )", "tics", "after what happened", "legal aid", "tax evasion", "can'?t (?:pay|afford)", "(?:i'?m|we'?re|are|am|flat|going) broke", "settlement (?:offer|money|cheque|check|agreement)", "testif\\w*", "witness statement", "detained", "naturali[sz]ation", "h-?1b", "warrants?", "accused", "charged with", "(?<!--)bail", "fraud(?! (?:detection|prevention|check))", "theft",
    "stolen(?! (?:paintings?|treasures?|jewels?|diamonds?|crown))", "blackmail\\w*", "off sick", "sick leave", "maternity", "paternity",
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

const MADE = "logo|branding|brand|landing page|brochure|flyer|poster|banner|menu|signage|sign|business cards?|label|headline|mockup|wireframe|opening|website|web ?site|web ?page|homepage";
/** Things made for a firm, hardly ever for somebody's own sake. */
const MADE_FOR_A_FIRM =
  "logo|branding|brand guide|landing page|brochure|headline|tagline|slogan|mockup|wireframe|website|web ?site|web ?page|homepage|price list|product photo|product description|packaging|box design|label design|(?:book )?cover(?: illustration| design)?|illustration|icon|widget|dashboard|(?:appointment )?booking (?:page|app|form|system)";
const CLINIC = "(?:(?:physio(?:therapy)?|veterinary|vet|medical|dental|eye|skin|walk-in|private|foot) )?(?:clinic|hospital|pharmacy|(?<=(?:physio|physiotherapy|veterinary|vet|medical|dental) )practice)";
const OFFICE = "(?:divorce|immigration|injury|family|criminal|bankruptcy|insolvency|employment) (?:lawyer|attorney|law firm|law office)|funeral (?:home|director|parlou?r)|debt collection (?:agency|company|firm)";
/** A trade or a kind of goods that sounds private, and a thing made for it: "a divorce lawyer's landing page", "health insurance logo". */
const TRADES: readonly RegExp[] = [
  new RegExp(
    `${START}(?:(?:health(?: ?care)? (?:insurance|food)|church|dental|dentist|medical (?:devices?|supply|equipment)|(?:divorce|immigration|injury|family|criminal|bankruptcy) (?:lawyer|attorney|law firm|law office))(?:'s|s')?` +
      `(?: (?:clinic|company|practice|office|store|shop)(?:'s)?)?|family (?:restaurant|diner|hotel|bakery|cafe|farm|shop|store)(?:'s)?)` +
      ` (?:packaging |web |new )?(${MADE})s?${END}`,
    "giu",
  ),
  new RegExp(
    `${START}(?:${CLINIC}|${OFFICE}|dentist|(?:payroll|medical|hospital|clinic|church) (?:software|platform)|(?:loan|mortgage|salary|pension) calculator|(?:dating|fitness|election|voting|meditation|parenting) app|funeral flowers?|wedding (?:photograph(?:y|er)|venue|dress (?:shop|store)|cake (?:shop|bakery)|cake)` +
      `|(?:kid|child|children|toddler|teen)(?:'?s|s')? (?:clothing|clothes|shoe|toy|furniture|book|board game)s?|baby (?:clothing|clothes|shoe|toy|furniture)s?|family (?:board|card) games?|easter (?:egg|bunny|chocolate)s?|health ?care (?:company|provider|startup))(?:'s|s')?` +
      `(?: (?:clinic|company|practice|business|brand|store|shop|office|app)(?:'s)?)? (?:new |web )?(${MADE_FOR_A_FIRM})s?${END}`,
    "giu",
  ),
  // The other way round: "a tagline for an insolvency law firm".
  new RegExp(`${START}(${MADE_FOR_A_FIRM}|app|flyer|poster)s? for (?:an? (?:client, an? |client's )?)(?:new |small |local )?(?:${CLINIC}|${OFFICE})(?! (?:near|that|which|where|i|we|to|with))${END}`, "giu"),
  // The app itself, but not what somebody puts into one.
  new RegExp(`${START}(?:dating|fitness|election|voting|meditation|parenting) (app)s?${END}(?! (?:profile|bio|message|opener|date|match|account|picture|photo))`, "giu"),
];
/** Words that name a place someone looks for as much as a thing being made: these do not stand alone, as a title does. */
const SITE = /^(?:web|home|app)/i;
const MAKING = words("(?:re)?design(?:ing|ed)?", "mak(?:e|ing)", "build(?:ing)?", "writ(?:e|ing)", "draft(?:ing)?", "creat(?:e|ing)", "draw(?:ing)?", "mock up", "cod(?:e|ing)", "fix(?:ing)?", "update", "updating", "edit(?:ing)?", "translat(?:e|ing)");
/** Theirs, or one everybody in the talk knows: "our church website", "the new church website". */
const SOMEBODYS = /(?:^| )(?:my|our|the|his|her|their|your|this|that)(?: [\p{L}'-]{1,20})?$/iu;
const SEEKING = words("find(?:ing)?", "look(?:ing)?", "search(?:ing)?", "lists?", "compar(?:e|ing)", "recommend\\w*", "near");
const FOR_A_CLIENT = /^(?:[ ,][\p{L}\d' ,-]{0,60})?[ ,](?:for (?:a|my|our) (?:new )?(?:client|customer)|client (?:project|work|job))\b/iu;
/** What a program, a game or a page does, in words that say something else of a person. */
const FIGURES_OF_SPEECH: readonly (readonly [RegExp, string])[] = [
  [new RegExp(`${START}(?:hospital|clinic|pharmacy|prison) (?:client|customer)(?:'s|s)?${END}`, "giu"), "client"],
  [new RegExp(`${START}(?:hospital|clinic|pharmacy|prison) (?:tycoon|simulator|simulation|management|manager|builder) game${END}`, "giu"), "game"],
  [new RegExp(`${START}game (?:about|set in|where you run) (?:running |managing |building |designing )?(?:a |an )?(?:hospital|clinic|pharmacy|prison|haunted church)${END}`, "giu"), "game"],
  [new RegExp(`${START}a client's (?:new |small )?(?:hospital|clinic|pharmacy|church|funeral home)(?! (?:stay|bill|visit|appointment|record|treatment))${END}`, "giu"), "a client"],
  [new RegExp(`${START}(?:hospital|clinic|pharmacy|prison|church|temple|graveyard) (?:level|map|scene|stage)s? (?:for|in|of) (?:our|my|the|a|your) game${END}`, "giu"), "game"],
  [new RegExp(`${START}(?:mother|father)'?s'? day (?=(?:flyer|poster|menu|sale|promotion|offer|campaign|banner|special|newsletter)s?${END})`, "giu"), ""],
  [new RegExp(`${START}(?:monk (?=fruit)|grave (?=accent)|up-?vote |vote (?=(?:button|count|widget)s?))`, "giu"), ""],
  [new RegExp(`${START}(?:an? |the |our )(?:children's|kid's|kids'?) (?=(?:book|menu|clothing|toy|magazine|museum)s?${END})`, "giu"), "a "],
  [new RegExp(`${START}(?:hires|spawns|unlocks) (?:new |more |a )?(?:nurse|doctor|guard|patient|prisoner)s?${END}`, "giu"), "adds"],
  [new RegExp(`${START}((?:process|processes|server|worker|job|thread|container|connection|session|daemon|socket|service|instance|battery)s?) (?:has |have |just |had )?(?:died|dead|dying)${END}`, "giu"), "$1 stopped"],
  [new RegExp(`${START}((?:customers|users|players|visitors|readers|shoppers|fans)) (?:can |could |to )?vote (?:on|for)${END}`, "giu"), "$1 choose"],
  [new RegExp(`${START}allerg(?:y|en|ens|ies) (?:icon|symbol|label|key|legend|table)s?${END}`, "giu"), "icon"],
];
const FAMILY_RUN = new RegExp(`${START}family[- ](?:run|owned)${END}`, "giu");

/** "The shop is at 12 Market Street": a place of business, said right before its address. */
const SHOP_ADDRESS = new RegExp(
  `${START}((?:[Ss]hop|[Ss]tore|[Bb]akery|[Cc]afe|[Rr]estaurant|[Oo]ffice|[Ss]tudio|[Vv]enue|[Ww]arehouse|[Ss]howroom|[Hh]otel|[Gg]allery)(?:'s)?(?: address| location)?)[,:]?(?: (?:is|at|on|in|address))*[,:]? ` +
    `${STREET}${END}(?:,? \\p{Lu}\\p{L}{1,30},? [A-Z]{2} \\d{5})?`,
  "gu",
);

/** The text with plain work taken out of the way, so that only the rest is judged as private. */
function withoutTrade(t: string): string {
  for (const [said, meant] of FIGURES_OF_SPEECH) t = t.replace(said, meant);
  for (const trade of TRADES) {
    const all = t;
    t = all.replace(trade, (whole: string, made: string, at: number) => {
      const before = (all.slice(Math.max(0, at - 60), at).split(/[.!?;:]/).pop() ?? "").trim();
      const alone = !before && !SITE.test(made);
      return alone || FOR_A_CLIENT.test(all.slice(at + whole.length, at + whole.length + 100)) || (MAKING.test(before) && !SOMEBODYS.test(before) && !SEEKING.test(before)) ? made : whole;
    });
  }
  return t
    .replace(FAMILY_RUN, "small")
    .replace(SHOP_ADDRESS, "$1");
}

/** Recognisably ordinary work. */
const WORK = words(
  "logos?", "brand\\w*", "taglines?", "wireframes?", "widgets?", "timeouts?", "branch(?:es)?", "commits?", "releases?", "staging", "docker", "endpoints?", "servers?", "queues?", "parsers?", "checkout", "design\\w*", "web ?sites?", "(?:web ?|landing )?pages?", "apps?", "code", "coding", "software", "bugs?", "api", "database", "repos?", "github", "javascript", "typescript", "python", "css", "html", "buttons?", "gifs?", "quiz(?:zes)?", "headers?", "footers?", "functions?", "slogans?", "print(?:ing|ers?)", "deploy\\w*", "launch\\w*", "plans?", "planning",
  "projects?", "products?", "customers?", "clients?", "sales", "marketing", "campaigns?", "newsletters?", "blog\\w*", "articles?", "headlines?", "copy", "drafts?", "edit(?:s|ing)?", "posters?", "flyers?", "brochures?", "menus?",
  "invoices?", "quotes?", "estimates?", "budgets?", "pric(?:e|es|ing)", "contracts?", "suppliers?", "vendors?", "inventory", "orders?", "shipping", "shops?", "stores?", "baker(?:y|ies)", "cafes?", "restaurants?", "roaster(?:y|ies)", "coffee",
  "kitchens?", "bathrooms?", "remodel\\w*", "renovat\\w*", "roof\\w*", "plumb\\w*", "contractors?", "gardens?", "landscap\\w*", "furniture", "deck", "tiles?", "paint(?:s|ing|ed)?", "wood(?:work\\w*)?",
  "pictures?", "photos?", "images?", "illustrat\\w*", "sketch\\w*", "draw\\w*", "colou?rs?", "fonts?", "layouts?", "icons?", "music", "songs?", "lyrics", "melod\\w*", "podcasts?", "audio", "videos?", "clips?", "animat\\w*", "films?", "scripts?",
  "3d", "models?", "games?", "presentations?", "slides?", "reports?", "spreadsheets?", "documents?", "proposals?", "meetings?", "agenda", "schedules?", "deadlines?", "calendar", "events?", "conference", "workshops?", "courses?", "lessons?",
  "recipes?", "croissants?", "cakes?", "bread", "cook\\w*", "travel", "trips?", "itinerar\\w*", "hotels?", "flights?", "research", "compar\\w*", "analy\\w*", "strateg\\w*", "business\\w*", "compan(?:y|ies)", "startups?", "teams?", "workflows?", "automat\\w*",
  "e-?mails?", "letters?", "translat\\w*", "summar\\w*", "templates?", "prototypes?", "packag\\w*", "labels?", "signs?", "signage", "catalog\\w*", "portfolio", "resumes?", "bees?", "honey", "hives?", "farm\\w*", "tools?", "machines?", "engin\\w*",
  "dashboards?", "faqs?", "csv", "pdfs?", "storyboards?", "sprints?", "backlogs?", "ads", "(?:video|second|print|search) ad", "(?:hero|pricing|contact) section", "dark mode", "divs?", "(?:bar|pie|line|gantt|org) charts?", "acceptance criteria", "user stor(?:y|ies)", "warehouses?", "wholesale\\w*", "retail\\w*", "pitch(?:es)?", "webinars?", "onboarding",
);
/** "Plan: …", "website: …": the word in front says what it is written on, not that what follows is work. */
const HEADING = /^[\p{L}'-]{1,20}(?: [\p{L}'-]{1,20}){0,2}: ?(?=\S)/u;
const WORK_ALONE = new RegExp(`^(?:${WORK.source})$`, "iu");

// ── A life or a job? ────────────────────────────────────────────────────────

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
    "crop cut center centre debug decide define delete deliver deploy describe design develop do double download draft draw edit email embed estimate expand expect explain export extend feel fetch figure fill find finish fix focus follow format generate get give go group guess guide handle " +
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

// ── The three questions ───────────────────────────────────────────────────────

/** One way of writing: no accents, no hidden characters, straight quotes, single spaces. */
function plain(raw: string): string {
  return raw
    .normalize("NFKD").replace(/(?!\uFE0F)\p{M}/gu, "").replace(/[\u200B-\u200F\u2060\uFEFF\u00AD]/g, "")
    .replace(/[\u2018\u2019\u02BC]/g, "'").replace(/[\u2010-\u2015]/g, "-").replace(/\s+/g, " ").trim();
}
const tokensOf = (t: string): string[] => (t.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}']*/gu) ?? []).map((w) => w.replace(/'s?$/, ""));

const isPlain = (rest: string, tokens: ReadonlySet<string>): boolean =>
  [...tokens].some(isName) || PLAIN.some((re) => re.test(rest)) || hasCardNumber(rest) || misspelt(tokens, PLAIN_SPELLED);

/** Does this text plainly name something private? Yes or no, and never which. */
export function namesPrivate(text: unknown): boolean {
  if (typeof text !== "string" || !text) return false;
  const rest = withoutTrade(plain(text.slice(0, SORT_MAX_CHARS)).slice(0, 2 * SORT_MAX_CHARS));
  return isPlain(rest, new Set(tokensOf(rest)));
}

/** A name, a word or a slip of the finger that is private, or perhaps private. */
const isPerhaps = (rest: string, tokens: readonly string[], once: ReadonlySet<string>): boolean =>
  isPlain(rest, once) || tokens.some((w) => listed(DOUBTFUL_NAMES, w)) || PERHAPS.some((re) => re.test(rest)) || misspelt(once, PERHAPS_SPELLED);

/**
 * May this text be about something private? With doubt, unlike namesPrivate; but being about a
 * life (a garden, an old car), not being plainly work, or not being English, is no reason here.
 * For where a model would otherwise write a line about somebody's conversation.
 */
export function mayBePrivate(text: unknown): boolean {
  if (typeof text !== "string" || !text) return false;
  // A birthday cake or card tells nothing by itself; the words around it are still read.
  const rest = withoutTrade(plain(text.slice(0, SORT_MAX_CHARS)).slice(0, 2 * SORT_MAX_CHARS)).replace(/\bbirthday (?:cakes?|cards?|gifts?|presents?|part(?:y|ies)|invit(?:es?|ations?))\b/g, " ");
  const tokens = tokensOf(rest);
  return isPerhaps(rest, tokens, new Set(tokens));
}

/**
 * Should this whole conversation stay out? Give it every part there is: the title, each message,
 * the words on its board, the text of any paper in it. One part that a rule finds private leaves all
 * of it out, and so does one that the rules can't place. They can miss something, see the top.
 * `mustSayWork`: also when no part of it names any work. Only where nobody looks again: BeeZilla's ideas for the Hive
 * are looked at by the person's own AI before anybody sees one (privacyAsk.ts), so there "the same for March" may stay.
 */
export function leaveOut(parts: readonly unknown[], mustSayWork = true): boolean {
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
    if (isPerhaps(rest, tokens, once)) return true;
    if (aboutALife(tokens) || !readsAsEnglish(rest, tokens)) return true;
    work ||= WORK.test(t.replace(HEADING, ""));
  }
  return mustSayWork && !work;
}
