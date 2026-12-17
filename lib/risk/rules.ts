// Layer 1 of the risk engine: instant phrase markers.
// Rules are a safety net, not the judge. A single HIGH rule on its own only
// gives MEDIUM in policy.ts; HIGH needs Claude's confirmation or two
// independent HIGH signals (when Claude is unavailable).

export type Level = "LOW" | "MEDIUM" | "HIGH";
export type Lang = "en" | "de" | "ru";

export type Category =
  | "impersonation" // bank, police, government, tech support, relative in trouble
  | "money_move" // transfer, "safe account", withdraw cash, crypto
  | "secret_codes" // PIN, TAN, verification code, passwords
  | "secrecy" // "don't tell anyone", "don't hang up"
  | "remote_access" // AnyDesk, TeamViewer, "install this app"
  | "gift_cards" // pay with gift cards / vouchers
  | "urgency"; // "right now", "within the hour", threats

export interface Rule {
  id: string;
  lang: Lang;
  category: Category;
  weight: Exclude<Level, "LOW">;
  pattern: RegExp;
  /** Short reason in English, shown to the caregiver and operator. */
  reason: string;
}

export interface RuleHit {
  ruleId: string;
  category: Category;
  weight: Exclude<Level, "LOW">;
  reason: string;
  /** The exact words that matched, for the operator page. */
  match: string;
}

// JS \b only knows ASCII letters, so it never fires next to ü, ä, ö or Cyrillic.
// L() gives a Unicode-aware "start of word" for German umlauts and Russian stems.
const L = (src: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${src})`, "u");

// Patterns run on lower-cased text with collapsed whitespace (ё is folded to е).
// Keep them about REQUESTS ("read me the code"), not mentions
// ("we will never ask for your code"), to avoid false alarms on real banks.
export const RULES: Rule[] = [
  // ---------- English ----------
  {
    id: "en.safe_account",
    lang: "en",
    category: "money_move",
    weight: "HIGH",
    pattern: /\b(safe|secure|protected|safety|new) (bank )?account\b/,
    reason: "Asks to move money to a 'safe account'",
  },
  {
    id: "en.move_money",
    lang: "en",
    category: "money_move",
    weight: "HIGH",
    pattern:
      /\b(move|transfer|wire|send) (all )?(your|the|of your) ?(money|savings|funds|balance)\b/,
    reason: "Asks to transfer money",
  },
  {
    id: "en.withdraw_cash",
    lang: "en",
    category: "money_move",
    weight: "HIGH",
    pattern: /\b(withdraw|take out) (the |your |all )?(cash|money|savings)\b/,
    reason: "Asks to withdraw cash",
  },
  {
    id: "en.courier_pickup",
    lang: "en",
    category: "money_move",
    weight: "HIGH",
    pattern: /\b(courier|colleague|officer|driver|friend) (will|is going to|can) (come|pick|collect)/,
    reason: "Someone will come to collect money or valuables",
  },
  {
    id: "en.need_money",
    lang: "en",
    category: "money_move",
    weight: "MEDIUM",
    pattern: /\bi need [\w ,.]{0,25}(euros?|dollars?|money|cash)\b/,
    reason: "Asks for money",
  },
  {
    id: "en.crypto",
    lang: "en",
    category: "money_move",
    weight: "HIGH",
    pattern: /\b(bitcoin|crypto(currency)?|bitcoin atm)\b/,
    reason: "Mentions paying in cryptocurrency",
  },
  {
    id: "en.read_code",
    lang: "en",
    category: "secret_codes",
    weight: "HIGH",
    pattern:
      /\b(read|tell|give|say|confirm)( me| us)? (the |your |that )?(\w+ )?(code|pin|password|tan|passcode|one[- ]time)\b/,
    reason: "Asks for a code, PIN or password",
  },
  {
    id: "en.code_sent",
    lang: "en",
    category: "secret_codes",
    weight: "HIGH",
    pattern: /\b(code|sms|text message) (we|i) (just )?sent( you)?\b/,
    reason: "Asks about a code that was just sent",
  },
  {
    id: "en.dont_tell",
    lang: "en",
    category: "secrecy",
    weight: "HIGH",
    pattern:
      /\b(don'?t|do not|never) (tell|call|talk to|mention|inform) (anyone|anybody|your|the bank|family|police|mom|mum|dad)/,
    reason: "Asks to keep the call secret",
  },
  {
    id: "en.dont_hang_up",
    lang: "en",
    category: "secrecy",
    weight: "MEDIUM",
    pattern: /\b(don'?t|do not) hang up\b|\bstay on the line\b/,
    reason: "Pressures to stay on the line",
  },
  {
    id: "en.remote_app",
    lang: "en",
    category: "remote_access",
    weight: "HIGH",
    pattern: /\b(anydesk|teamviewer|quick ?support|remote access|install (this|an|the) app)\b/,
    reason: "Asks to install remote-access software",
  },
  {
    id: "en.gift_cards",
    lang: "en",
    category: "gift_cards",
    weight: "HIGH",
    pattern: /\b(gift ?cards?|itunes|google play|steam|amazon) (cards?|vouchers?)\b|\bgift cards?\b/,
    reason: "Asks to pay with gift cards",
  },
  {
    id: "en.bank_security",
    lang: "en",
    category: "impersonation",
    weight: "MEDIUM",
    pattern:
      /\b(bank'?s? (security|fraud) (department|team)|fraud (department|team)|security department)\b/,
    reason: "Claims to be from a bank security department",
  },
  {
    id: "en.from_bank",
    lang: "en",
    category: "impersonation",
    weight: "MEDIUM",
    pattern: /\b(i'?m|i am|this is|calling|call(ing)?) from your bank\b/,
    reason: "Claims to be from the bank",
  },
  {
    id: "en.authority",
    lang: "en",
    category: "impersonation",
    weight: "MEDIUM",
    pattern: /\b(this is|i am|i'm) (the |a |from the )?(police|detective|officer|tax office|irs|microsoft|tech support)\b/,
    reason: "Claims to be police, government or tech support",
  },
  {
    id: "en.relative_trouble",
    lang: "en",
    category: "impersonation",
    weight: "MEDIUM",
    pattern:
      /\b(it'?s me,? (grandma|granny|mom|mum)|(grandma|granny|mom|mum),? it'?s me|i('?m| am) in (trouble|jail|hospital)|had an accident)\b/,
    reason: "Claims to be a relative in trouble",
  },
  {
    id: "en.urgency",
    lang: "en",
    category: "urgency",
    weight: "MEDIUM",
    pattern:
      /\b(right now|immediately|within (the|an|one) hour|before it'?s too late|you will (be arrested|lose everything))\b/,
    reason: "Creates urgency or threatens",
  },

  // ---------- German (Austria) ----------
  {
    id: "de.safe_account",
    lang: "de",
    category: "money_move",
    weight: "HIGH",
    pattern: /\b(sicheres?|geschützte[sn]?|neues?) (konto|bankkonto)\b|\bsicherheitskonto\b/,
    reason: "Asks to move money to a 'safe account'",
  },
  {
    id: "de.transfer",
    lang: "de",
    category: "money_move",
    weight: "HIGH",
    pattern: L("überweis(en|ung)|geld (abheben|überweisen|transferieren)|ihr (geld|erspartes)"),
    reason: "Asks to transfer or withdraw money",
  },
  {
    id: "de.pickup",
    lang: "de",
    category: "money_move",
    weight: "HIGH",
    pattern: L(
      "(kollege|bote|kurier|beamter?) (kommt|holt|wird .{0,20}abholen)|" +
        "(geld|bargeld|schmuck|wertsachen|gold)[\\p{L} ]{0,30}(abholen|übergeben|mitgeben|abgeben)",
    ),
    reason: "Someone will come to collect money or valuables",
  },
  {
    id: "de.read_code",
    lang: "de",
    category: "secret_codes",
    weight: "HIGH",
    pattern: L(
      "(tan|pin|code|passwort|bestätigungscode|kartennummer|prüfziffer)(?![\\p{L}]).{0,30}(vorlesen|nennen|sagen|durchgeben|mitteilen)|" +
        // separable verbs: "lesen Sie mir den Code vor", "geben Sie mir die TAN durch"
        "(lesen|geben|sagen) sie (mir |uns )?(bitte )?(den |die |das |ihren |ihre )?(code|tan|pin|passwort|kartennummer)[\\p{L} ,]{0,40}(vor|durch)(?![\\p{L}])",
    ),
    reason: "Asks for a code, PIN or password",
  },
  {
    id: "de.secrecy",
    lang: "de",
    category: "secrecy",
    weight: "HIGH",
    pattern: L(
      "(niemandem|keinem) (etwas )?(sagen|erzählen)|sagen sie (das )?niemandem|" +
        "sag(en sie)? (es |das )?(mama|papa|der polizei|der bank|ihrer familie|ihren kindern) nichts|das bleibt unter uns",
    ),
    reason: "Asks to keep the call secret",
  },
  {
    id: "de.remote_app",
    lang: "de",
    category: "remote_access",
    weight: "HIGH",
    pattern: /\b(anydesk|teamviewer|fernwartung|app installieren)\b/,
    reason: "Asks to install remote-access software",
  },
  {
    id: "de.gift_cards",
    lang: "de",
    category: "gift_cards",
    weight: "HIGH",
    pattern: /\b(gutscheinkarten?|guthabenkarten?|paysafecard|gutscheine? kaufen)\b/,
    reason: "Asks to pay with gift cards",
  },
  {
    id: "de.need_money",
    lang: "de",
    category: "money_move",
    weight: "MEDIUM",
    pattern: L("ich brauche [\\p{L}\\d ,.]{0,25}(geld|euro|tausend)|dringend geld"),
    reason: "Asks for money",
  },
  {
    id: "de.crypto",
    lang: "de",
    category: "money_move",
    weight: "HIGH",
    pattern: L("bitcoin|krypto"),
    reason: "Mentions paying in cryptocurrency",
  },
  {
    id: "de.dont_hang_up",
    lang: "de",
    category: "secrecy",
    weight: "MEDIUM",
    pattern: L("legen sie (bitte )?nicht auf|bleiben sie (am apparat|in der leitung|dran)"),
    reason: "Pressures to stay on the line",
  },
  {
    id: "de.prize",
    lang: "de",
    category: "money_move",
    weight: "MEDIUM",
    pattern: L("sie haben [\\p{L} ]{0,20}gewonnen|gewinnspiel|gewinn (abholen|auszahlen)"),
    reason: "Claims you won a prize",
  },
  {
    id: "de.authority",
    lang: "de",
    category: "impersonation",
    weight: "MEDIUM",
    pattern: L(
      "(hier (ist|spricht) (die |das )?|von der )(polizei|kriminalpolizei|finanzamt|bundeskriminalamt|pensionsversicherung)|" +
        "sicherheitsabteilung (ihrer|der) bank|microsoft|technische[rn]? (support|kundendienst)|europol|interpol",
    ),
    reason: "Claims to be police, government, bank security or tech support",
  },
  {
    id: "de.relative_trouble",
    lang: "de",
    category: "impersonation",
    weight: "MEDIUM",
    pattern: /\b(ich bin('?s)?,? (oma|mama)|rate mal,? wer|unfall gehabt|ich (bin|stecke) in schwierigkeiten)\b/,
    reason: "Claims to be a relative in trouble",
  },
  {
    id: "de.urgency",
    lang: "de",
    category: "urgency",
    weight: "MEDIUM",
    pattern: /\b(sofort|sonst verlieren sie|innerhalb (einer|der nächsten) stunde|es eilt)\b/,
    reason: "Creates urgency or threatens",
  },
  // ---------- Russian ----------
  // Imperative verbs on purpose: real banks say "мы никогда не попросим НАЗВАТЬ код"
  // (infinitive), scammers say "НАЗОВИТЕ код".
  {
    id: "ru.safe_account",
    lang: "ru",
    category: "money_move",
    weight: "HIGH",
    pattern: L("(безопасн|защищенн|резервн|специальн|страхов)\\p{L}* (банковск\\p{L}* )?(сч[её]т|ячейк)"),
    reason: "Asks to move money to a 'safe account'",
  },
  {
    id: "ru.move_money",
    lang: "ru",
    category: "money_move",
    weight: "HIGH",
    pattern: L(
      "(переведите|переведи|перевести|перечислите|отправьте|скиньте)[\\p{L}\\d ,]{0,30}(деньг|денег|сбережени|накоплени|средств|все со сч)",
    ),
    reason: "Asks to transfer money",
  },
  {
    id: "ru.withdraw_cash",
    lang: "ru",
    category: "money_move",
    weight: "HIGH",
    pattern: L("(снимите|сними|снять|обналичьте)[\\p{L} ]{0,20}(деньг|денег|наличн|сбережени|все)"),
    reason: "Asks to withdraw cash",
  },
  {
    id: "ru.handover",
    lang: "ru",
    category: "money_move",
    weight: "HIGH",
    pattern: L(
      "(передайте|передай|отдайте|отдай|забер[её]т|заберут)[\\p{L} ]{0,30}(деньг|денег|наличн|сбережени|ценност|украшени|золот|карт)|" +
        "(приедет|подъедет|придет|зайдет)[\\p{L} ]{0,30}за деньгами",
    ),
    reason: "Someone will come to collect money or valuables",
  },
  {
    id: "ru.need_money",
    lang: "ru",
    category: "money_move",
    weight: "MEDIUM",
    pattern: L("(мне|нам) (срочно )?нужн\\p{L}* [\\p{L}\\d ,]{0,25}(деньг|денег|евро|рубл|тысяч|сумм)"),
    reason: "Asks for money",
  },
  {
    id: "ru.crypto",
    lang: "ru",
    category: "money_move",
    weight: "HIGH",
    pattern: L("биткоин|биткойн|криптовалют|крипто|usdt|bitcoin"),
    reason: "Mentions paying in cryptocurrency",
  },
  {
    id: "ru.investment",
    lang: "ru",
    category: "money_move",
    weight: "MEDIUM",
    pattern: L("гарантированн\\p{L}* доход|инвестиц|брокер|выиграли|выигрыш|приз"),
    reason: "Promises easy profit or a prize",
  },
  {
    id: "ru.read_code",
    lang: "ru",
    category: "secret_codes",
    weight: "HIGH",
    pattern: L(
      "(назовите|назови|продиктуйте|продиктуй|скажите|скажи|сообщите|зачитайте|прочитайте|подтвердите)" +
        "[\\p{L} ,]{0,30}(код|парол|пин|tan|тан(?!\\p{L})|номер карт|cvv|cvc|три цифры|срок действия)",
    ),
    reason: "Asks for a code, PIN or card details",
  },
  {
    id: "ru.code_sent",
    lang: "ru",
    category: "secret_codes",
    weight: "MEDIUM", // real banks also mention SMS codes, so this alone is weak
    pattern: L("(код|смс|эсэмэс|смску|сообщени\\p{L}*)[\\p{L} ]{0,20}(пришел|придет|пришло|отправили|выслали|сейчас придет)"),
    reason: "Talks about a code that was just sent",
  },
  {
    id: "ru.dont_tell",
    lang: "ru",
    category: "secrecy",
    weight: "HIGH",
    // "никому не сообщайте код" is a real bank's warning, so a code after it does not count.
    pattern: L(
      "никому не (говорите|говори|рассказывайте|рассказывай|сообщайте)(?! (код|парол|пин|данн|номер))|" +
        "не (говорите|говори|рассказывайте|рассказывай|звоните) (ничего )?(родным|родственникам|детям|дочери|сыну|маме|папе|в банк|в полицию)|" +
        "тайн\\p{L}* следствия|о неразглашении",
    ),
    reason: "Asks to keep the call secret",
  },
  {
    id: "ru.dont_hang_up",
    lang: "ru",
    category: "secrecy",
    weight: "MEDIUM",
    pattern: L("не (кладите|бросайте|вешайте|клади) трубку|оставайтесь на линии"),
    reason: "Pressures to stay on the line",
  },
  {
    id: "ru.remote_app",
    lang: "ru",
    category: "remote_access",
    weight: "HIGH",
    pattern: L(
      "anydesk|any desk|энидеск|эни деск|teamviewer|тимвьюер|rustdesk|раст ?деск|удаленн\\p{L}* доступ|" +
        "установите (приложение|программу)|скачайте (приложение|программу)",
    ),
    reason: "Asks to install remote-access software",
  },
  {
    id: "ru.gift_cards",
    lang: "ru",
    category: "gift_cards",
    weight: "HIGH",
    pattern: L("подарочн\\p{L}* карт|ваучер|paysafecard|пейсейф"),
    reason: "Asks to pay with gift cards",
  },
  {
    id: "ru.authority",
    lang: "ru",
    category: "impersonation",
    weight: "MEDIUM",
    pattern: L(
      "(служб|отдел)\\p{L}* безопасности|финансов\\p{L}* мониторинг|центробанк|центральн\\p{L}* банк|" +
        "следовател|полици|фсб|прокуратур|налогов\\p{L}* (служб|инспекц)|пенсионн\\p{L}* фонд|соцзащит|майкрософт|microsoft|техподдержк",
    ),
    reason: "Claims to be police, government, bank security or tech support",
  },
  {
    id: "ru.relative_trouble",
    lang: "ru",
    category: "impersonation",
    weight: "MEDIUM",
    pattern: L(
      "попал\\p{L}* в (аварию|дтп|беду|больниц|полици)|сбил\\p{L}* (человека|женщину|пешехода)|я в беде|" +
        "(мама|мам|бабушка|бабуль|баб),? это я|угадай,? кто",
    ),
    reason: "Claims to be a relative in trouble",
  },
  {
    id: "ru.urgency",
    lang: "ru",
    category: "urgency",
    weight: "MEDIUM",
    pattern: L(
      "срочно|немедленно|прямо сейчас|в течение (часа|\\p{L}+ минут)|пока не поздно|" +
        "иначе (вы )?(потеряете|вас арестуют|все деньги)|уголовн\\p{L}* дел",
    ),
    reason: "Creates urgency or threatens",
  },
];

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[’`]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Runs every rule for the language over the caller's text. One hit per rule. */
export function matchRules(text: string, lang?: Lang): RuleHit[] {
  const t = normalize(text);
  const hits: RuleHit[] = [];
  for (const rule of RULES) {
    if (lang && rule.lang !== lang) continue;
    const m = rule.pattern.exec(t);
    if (m) {
      hits.push({
        ruleId: rule.id,
        category: rule.category,
        weight: rule.weight,
        reason: rule.reason,
        match: m[0],
      });
    }
  }
  return hits;
}

/**
 * Level from rules alone (used when Claude is slow or down).
 * HIGH needs two HIGH hits from different categories, e.g. "safe account" + "read me the code".
 * One HIGH hit, or MEDIUM hits from two categories, gives MEDIUM.
 */
export function rulesLevel(hits: RuleHit[]): Level {
  const highCats = new Set(hits.filter((h) => h.weight === "HIGH").map((h) => h.category));
  const allCats = new Set(hits.map((h) => h.category));
  if (highCats.size >= 2) return "HIGH";
  if (highCats.size === 1 && allCats.size >= 2) return "HIGH";
  if (highCats.size === 1 || allCats.size >= 2) return "MEDIUM";
  return "LOW";
}
