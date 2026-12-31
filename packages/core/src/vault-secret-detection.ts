// What looks like a password or an access key. This is the one list for everything that saves, indexes, reminds or
// exports text: a text that holds a key is refused, a text about passwords, tokens or limits is not.

const oneOf = (words: string) => `(?:${words.trim().split(/\s+/).join("|")})`;

const privateKeyMarker =
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;

// These keys have a fixed length, so they count only when the character after them is known.
const fixedLengthKeys = [
  /(?:^|[^A-Za-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?:$|[^A-Za-z0-9])/,
  /(?:^|[^A-Za-z0-9])AIza[0-9A-Za-z_-]{35}(?:$|[^A-Za-z0-9_-])/,
] as const;

// Names such as npm_config_registry, hf_hub_download and pypi-publish have no run of 16 letters and digits, and a
// long word such as npm_internationalization has no digit and no capital letter.
const knownKeys = [
  /(?:^|[^A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}/,
  /(?:^|[^A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}/,
  /(?:^|[^A-Za-z0-9])glpat-[A-Za-z0-9_-]{16,}/,
  /(?:^|[^A-Za-z0-9])(?:npm|hf)_(?=[a-z]*[A-Z\d])[A-Za-z0-9]{16,}/,
  /(?:^|[^A-Za-z0-9])pypi-(?:AgE[A-Za-z0-9_-]{16,}|(?=[a-z]*[A-Z\d])[A-Za-z0-9]{16,})/,
  /(?:^|[^A-Za-z0-9])SG\.[A-Za-z0-9_-]{16,99}\.[A-Za-z0-9_-]{16,}/,
  /(?:^|[^A-Za-z0-9])sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/,
  /(?:^|[^A-Za-z0-9])[rs]k[-_](?:(?:live|test)_)?(?=[a-z]*[A-Z\d])[A-Za-z0-9]{16,}/,
  /(?:^|[^A-Za-z0-9])(?:xox[a-z]|xapp-\d)-[A-Za-z0-9-]{10,}/,
  /(?:^|[^A-Za-z0-9])whsec_(?=[a-z]*[A-Z\d])[A-Za-z0-9+/=]{16,}/,
  // A signed web token.
  /(?:^|[^A-Za-z0-9])eyJ[A-Za-z0-9_-]{6,999}\.[A-Za-z0-9_-]{6,999}\.[A-Za-z0-9_-]{6,}/,
  // Whoever has a signed address may open it, and whoever has the address of a webhook may post there.
  /[?&](?:sig|signature|x-(?:amz|goog)-signature)=[\w%+/=~-]{32,}/i,
  /https?:\/\/(?:[\w-]{1,63}\.){0,4}(?:web)?hooks?\.[\w.-]{1,99}\/(?=[^\s"'<>]{0,99}\d)[^\s"'<>]{8,}/i,
  /https?:\/\/[^\s"'<>]{1,200}\/webhook(?:s|b2|-test)?\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i,
  /https?:\/\/(?:\w{1,20}\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]{16,}/i,
] as const;

const credentialUri =
  /(?<=[A-Za-z][A-Za-z0-9+.-]{1,31}):\/\/([^\s/:@]*:[^\s/@]+)@/g;

const credentialKeys = new Set([
  "password",
  "passwords",
  "passwd",
  "pwd",
  "secret",
  "secrets",
  "secretkey",
  "apikey",
  "apikeys",
  "accesskey",
  "accesstoken",
  "authtoken",
  "bearer",
  "bearertoken",
  "clientsecret",
  "privatekey",
  "token",
  "tokens",
  "awsaccesskeyid",
  "awssecretaccesskey",
  "awssessiontoken",
  "databaseurl",
  "connectionstring",
  "credential",
  "credentials",
]);

const passwordWords =
  "password passwords passwd passphrase passcode passwort kennwort contraseña contrasena senha wachtwoord пароль pwd";
const credentialWords = new Set(
  `${passwordWords} credential credentials secret secrets token tokens bearer`.split(
    " ",
  ),
);

const keyKinds =
  "api access account auth encryption hmac license master private secret signing";
const credentialWordPairs = new Set([
  ...keyKinds.split(" ").flatMap((kind) => [`${kind}:key`, `${kind}:keys`]),
  "database:url",
  "connection:string",
]);

const placeholderValues = new Set([
  "redacted",
  "masked",
  "placeholder",
  "example",
  "sample",
  "changeme",
  "change-me",
  "not-a-secret",
  "notasecret",
  "dummy",
  "fake",
  "none",
  "null",
  "undefined",
]);

function normalizedCredentialKey(key: string): string {
  return key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
}

function keyWords(key: string): string[] {
  return key
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

function isCredentialKey(key: string): boolean {
  // SMTP_PASS, but not "first pass".
  if (credentialKeys.has(normalizedCredentialKey(key)) || /_PASS$/.test(key)) {
    return true;
  }
  const words = keyWords(key);
  if (
    words.some(
      (word) =>
        credentialWords.has(word) || /(?:password|secret|token)$/.test(word),
    )
  ) {
    return true;
  }
  for (let index = 0; index + 1 < words.length; index += 1) {
    if (credentialWordPairs.has(`${words[index]}:${words[index + 1]}`)) {
      return true;
    }
  }
  return false;
}

function isPlaceholder(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (normalized === "") return true;
  // The second kind is a bracket or a sign that the text goes on with.
  if (
    /^(?:\*+|x+|-+|•+|\$\{[^}]+\}|\{\{[^}]+\}\})$/.test(normalized) ||
    /^[^\p{L}\p{N}]{1,5}$/u.test(normalized)
  ) {
    return true;
  }
  // "sk-...", "your-api-key" and "<set in CI>" stand for a value.
  const shortened = /^([\w-]{0,12})(?:\.{3}|…)$/.exec(normalized)?.[1];
  if (
    (shortened !== undefined && !looksLikeKey(shortened, true)) ||
    /^(?:your(?:[-_ ][a-z]+)+|<[a-z]+(?:[-_ ][a-z]+)+>)$/.test(normalized)
  ) {
    return true;
  }
  const anglePlaceholder =
    normalized.startsWith("<") &&
    normalized.endsWith(">") &&
    !normalized.slice(1, -1).includes("<") &&
    !normalized.slice(1, -1).includes(">");
  const squarePlaceholder =
    normalized.startsWith("[") &&
    normalized.endsWith("]") &&
    !normalized.slice(1, -1).includes("[") &&
    !normalized.slice(1, -1).includes("]");
  if (anglePlaceholder || squarePlaceholder) {
    const label = normalized.slice(1, -1);
    if (
      placeholderValues.has(label) ||
      /^(?:password|secret|token|api[-_ ]?key)$/.test(label) ||
      /^your[-_ ](?:password|secret|token|api[-_ ]?key)$/.test(label)
    ) {
      return true;
    }
  }
  return placeholderValues.has(normalized);
}

// The ids of messages, runs, payments and the like say by their beginning that they are no keys.
const idKind =
  "\\b(?:acct|asst|batch|call|chatcmpl|cs|dpl|evt|file|gen|msg|msgbatch|org|pi|price|prj|proj|req|resp|run|step|sub|team|thread|toolu|user)[_-](?!\\w*secret)";
const tokenKind =
  "(?:max(?:imum)?(?: new)?|min(?:imum)?|input|output|prompt|completion|context|window|reasoning|thinking|budget|total|cached)";
// The name of a field may say so in more words than a sentence: keepRecentTokens, tokensBefore, num_tokens.
const tokenField = `(?:${tokenKind}|after|average|before|burst|cache|chunk|creation|estimated|in|keep|left|limit|n|num|out|rate|read|recent|remaining|reserved?|saved|to sample|used|write)`;
const tokenSettingName = new RegExp(
  `^(?:(?:${tokenField} )+tokens(?: ${tokenField})*|tokens(?: ${tokenField})+|(?:${tokenKind} )*tokens? (?:limit|budget|count)|(?:${tokenKind} )*tokens per (?:second|minute|hour|day|request))$`,
);
const tokenKindsBefore = new RegExp(
  `(?:^|[^A-Za-z0-9_-])((?:${tokenKind}[ \\t]+)*${tokenKind})$`,
  "i",
);
const shortNumber =
  "(?:\\d{1,8}|\\d{1,3}[,_]\\d{3}|\\d{1,2}(?:[,_]\\d{3}){2})(?: ?[km]\\b)?";
// One number or a range. No long number may follow it, and the next 200 characters of the line may hold
// ordinary words, names such as gpt-4o, commits and ids, but no run of eight or more letters mixed with digits.
const tokenSettingValue = new RegExp(
  `^${shortNumber}(?: ?(?:-|–|to|\\.\\.) ?${shortNumber})?(?![\\p{L}\\p{N}_])(?![^\\p{L}\\p{N}\\r\\n]*\\p{N}{7})(?!.{0,200}(?<![\\p{L}\\p{N}]|\\b(?:commit|id) |${idKind})(?=[\\p{L}\\p{N}]*(?:\\p{L}\\p{N}|\\p{N}\\p{L}))[\\p{L}\\p{N}]{8,})`,
  "iu",
);

/** A limit of a language model, such as max_tokens: 4096. The whole name has to say so, also in the words before the key. */
function isTokenSetting(
  text: string,
  { key, at }: Pick<NamedValue, "key" | "at">,
  value: string,
): boolean {
  const before = /[ \t]/.test(text.charAt(at - 1))
    ? tokenKindsBefore.exec(text.slice(Math.max(0, at - 61), at - 1))?.[1]
    : undefined;
  const name = keyWords(`${before ?? ""} ${key}`).join(" ");
  return tokenSettingName.test(name) && tokenSettingValue.test(value);
}

// The public address of a contract or an account. The key that belongs to one has 64 digits.
const publicAddress = "0x[\\da-f]{40}(?![\\da-z])";
// Names that mix letters and digits and are no keys: sha256, OAuth2, base64url, 1Password, 30days.
const technicalWord = new RegExp(
  `^(?:1password|(?:hmac)?(?:aes|md|rsa|sha)\\d+\\w{0,8}|(?:es|hs|ps|rs)\\d{3,4}|x(?:509|25519)|${oneOf(
    "argon auth base bcrypt blake ed float http int ipv node oauth pbkdf postgres python secp tls uint utf web windows",
  )}\\d+\\w{0,9}|\\d+${oneOf(
    "[kmgt]i?b? bits? bytes? chars? characters? days? hours? min(?:ute)?s? ms s(?:ec(?:ond)?s?)? st nd rd th",
  )}|${publicAddress})$`,
  "i",
);

/** Holds a word that nobody writes in a sentence: six or more letters mixed with digits, or a long number. */
function looksLikeKey(text: string, alone = false): boolean {
  return text.split(/[\s"'`,;|()<>[\]{}=]+/).some((word) => {
    // An address, a path and a file name may hold numbers and ids.
    const place =
      /^(?:[a-z][a-z0-9+.-]*:\/\/|[~.]{0,2}[\\/]|[a-z]:[\\/])|\.[a-z]{1,5}[.:!?]*$/i.test(
        word,
      );
    // A name with a version: Python3.12.
    if (/^[a-z]+-?v?\d+(?:\.\d+)+[.:!?]*$/i.test(word)) return false;
    return word
      .replaceAll(/[#$%^&*!~+]/g, "")
      .split(/[^\p{L}\p{N}]+/u)
      .some((run) => {
        if (!/\p{N}/u.test(run) || technicalWord.test(run)) return false;
        if (!/\p{L}/u.test(run)) return !place && run.length >= (alone ? 6 : 8);
        // The short name of a commit.
        if (!alone && /^[0-9a-f]{7,12}$/.test(run)) return false;
        return run.length >= (place ? 16 : 6);
      });
  });
}

/**
 * Small letters, capital letters and digits change too often for the name of a file or a function: "3W+kcThdpgk20O", but
 * not "AwsSigV4Signer".
 */
function isJumbled(text: string): boolean {
  const changes =
    text.match(
      /(?<=[a-z])[A-Z]|(?<=[A-Za-z])\d|(?<=\d)[A-Za-z]|(?<=[A-Z])[A-Z](?=[a-z])/g,
    )?.length ?? 0;
  return (
    changes >= 3 && changes * 4 >= text.replaceAll(/[^A-Za-z\d]/g, "").length
  );
}

/** Where a password or a key is read from, not the value itself: a variable, a call, a file, an address. */
function isReference(value: string, clause: string): boolean {
  const word = value.trim().replace(/[.:!?]+$/, "");
  // A password may look like a path or a call, too: "/3W+kcThdpgk20O/", "j4f7(4fp1a))dise".
  const isPlace = !isJumbled(/^\S*/.exec(clause.trim())?.[0] ?? "");
  return (
    value === "?" ||
    // A name such as SUMMER_2024 may be the password itself.
    /^(?:\$(?:env:)?[A-Z][A-Z0-9_]{2,}|\$\d|%[A-Z][A-Z0-9_]+%|[A-Z][A-Z0-9]*(?:_[A-Z][A-Z0-9]*)+)$/.test(
      word,
    ) ||
    (/^(?:\$\w+|[A-Z][A-Z0-9_]+)$/.test(word) && isCredentialKey(word)) ||
    (isPlace &&
      /^(?:[~.]{0,2}[\\/][\w@.]|[A-Za-z]:[\\/]|\.env\b)/.test(word)) ||
    /^[a-z][a-z0-9+.-]*:\/\/[^\s@]+$/.test(word) ||
    /^[\w./\\:~-]*\.(?:cfg|conf|env|ini|js|json|key|md|npmrc|pem|py|toml|ts|txt|ya?ml)$/.test(
      word,
    ) ||
    // "$(gh auth token)", "{token}", "[file](path)", "await getToken()", "{ type: 'string' }", "'?token=' + token",
    // "environ['TOKEN']", "Promise<string>", "Option<String>"
    (isPlace &&
      /^(?:\$\([a-z][\w./-]*[\s)]|\{[\w$.]+\}|\[[^\]\r\n]+\]\(|(?:(?:async|await|new)\s+)?[A-Za-z_$][\w$.?:]*\((?!\S*\)\w)[^\r\n]*\)|async\s*\(|\{\s*["']?(?:type|required)\b| ?\+ |[A-Za-z_$][\w$.]*\[["'\w][^\]\r\n]*\](?!\d)|(?:Array|AsyncIterable|Iterable|List|Map|Optional|Partial|Promise|ReadonlyArray|Record|Set)<|[A-Z][A-Za-z]{2,}<[A-Za-z][A-Za-z ,<>[\]|]*>)/.test(
        clause,
      )) ||
    (/^[A-Za-z_$][\w$]*(?:[?!]?\.[A-Za-z_$][\w$]*)+$/.test(word) &&
      word
        .split(/[?!]?\./)
        .some((part) => part === "env" || isCredentialKey(part)))
  );
}

// "secretName", "token_type" and "password policy" say something about it, and an "eos_token" is a word of a model.
const propertyName = new RegExp(
  `^(?:.+ ${oneOf(
    "age cost count endpoint env expires expiry field file header helper length lifetime manager name names path paths policy provider rotation rounds rules scope scopes size source status store ttl type types var variable",
  )}|${oneOf("bos cls eos mask pad sep special stop unk")} tokens?)$`,
);

const nothingToHide = new RegExp(
  `^[&*]?${oneOf(
    "array blocked bool boolean broken bytes dict done empty expired failed failing false fixed include inherit invalid merged missing no none null number object ok okay omit open optional pending planned read removed required revoked same-origin secretstr secretstring skipped str string tbd text todo true unchanged undefined unknown unset valid void working works write yes",
  )}(?=\\s*(?:$|[|,;.!)[\\]</("'\`=]))`,
  "i",
);

const amount = new RegExp(
  `^\\d{1,5}(?:[.,]\\d+)?(?: ?(?:-|–|to) ?\\d{1,5})?[ -]?${oneOf(
    "bits? bytes? characters? chars? days? digits? d h hours? hrs? letters? m min mins? minutes? months? ms [kmg]b s secs? seconds? weeks? words? years?",
  )}(?![\\w-])`,
  "i",
);
// The version of a package such as jsonwebtoken: "^9.0.2".
const packageVersion =
  /^[\^~<>=v ]{0,3}\d{1,4}(?:\.\d{1,4}){1,3}(?:-[a-z]+[.\d]*)?(?![\w@.])/i;
// "Passwords: 3 places still log them."
const severalOfThem = /^\d{1,3} [a-z]{3,}\b/i;
// How many tokens there are: "2440 before", "2,440", "128k". A second number right behind it would be a code.
const countOfTokens =
  /^[~≈<>]? ?(?:\d{1,7}|\d{1,3}(?:[.,_]\d{3})+)(?:[.,]\d+)?(?: ?[km])?(?![\p{L}\p{N}_])(?![\s,;/]*\d)/iu;

// How a text begins that says something about a password or a key, and goes on: "stored in …", "one per …".
const describing = new RegExp(
  `^(?:${oneOf(`
    a after all always an any at before both by can cannot each every for from has have if in inside into it its max
    maximum min minimum must needs never no not on once one only or per plain same see separate should since single the
    they this through twice two under unique until up uses via we when where while will with within without you
    argon2(?:id?|d)? base64 bcrypt hashes hex JWTs? opaque pbkdf2 random scrypt string uuids?
    ask comes expires? gets goes lives long-lived rotates? short-lived stays
    accepted added applied broken cached checked cleared compared copied counted created deleted derived disabled done
    encoded encrypted expired failed failing fails fetched fixed generated given handled hashed hidden injected
    invalidated issued kept known limited loaded logged managed masked merged missing moved needed optional passed
    pending planned printed protected provided published read redacted refreshed rejected released removed renamed
    renewed replaced requested required restricted returned revoked rotated salted saved scoped sent shared shown
    signed skipped stored supplied taken tested tied trimmed typed unchanged used validated verified works written
  `)}|(?:changed|reset|set|switched|updated)(?!\\s+to\\b))(?:[,:;]?\\s+\\S|[.!]?\\s*$)`,
  "i",
);

const sentence =
  /^[A-Za-z][a-z]+ (?:the|an?|it|them|its|their|our|your|this|that|these|those|all|any|no|every|each)\b/;
// A token or a key is never a plain word, so two words are no value, unless a comment follows the first. One word
// with a capital letter and a full stop is a sentence: "Solved."
const wordsAboutTokens =
  /^(?:(?=\S*\p{L})\S+\s+(?!(?:for|on|in|at|from|to|is|was)\b)\S|[A-Z][A-Za-z]*\.(?:\s|$))/u;

// "USDC token: 0xA0b8…"
const addressOfToken = new RegExp(`^${publicAddress}`, "i");

// "it is pineapple", "now pineapple", "changed to pineapple", "for the team: pineapple": the one word after it may be
// the password itself.
const statedWord = new RegExp(
  `(?:^(?:always|all|both|only|still)|\\b(?:is|are|was|now|currently)|\\b${oneOf(
    "changed reset rotated set switched updated",
  )}\\b[^,.;]{0,60} to|^[^,;()]{1,80}[:=])\\s+["'\`]?(\\p{L}{4,})["'\`]?(?=[.!]?\\s*(?:$|[,;)]))`,
  "giu",
);
// What a password can be without being one: "wrong", and most words that end like "optional" or "encrypted".
const aboutPasswords = new RegExp(
  `^(?:${oneOf(
    "correct fine good here insecure known long lost okay plaintext same secure sent short shown strong there unknown weak wrong",
  )}|\\w+${oneOf(
    "able al ant ary ed en ent ful ible ic ing ive less ly ory ous",
  )})$`,
  "i",
);

function mayBePassword(word: string): boolean {
  return !(
    isPlaceholder(word) ||
    nothingToHide.test(word) ||
    describing.test(word) ||
    aboutPasswords.test(word)
  );
}

// The words above are English. In another language only one word alone counts as the value.
const otherLanguage = new RegExp(
  `(?:^|\\s)${oneOf("passwort kennwort contraseña contrasena senha wachtwoord пароль")}$`,
);

/** The text after the name says something about a password or a key, and holds none: "rotated every 30 days". */
function isDescription(
  { key, sign }: Pick<NamedValue, "key" | "sign">,
  value: string,
  clause: string,
  quoted: boolean,
): boolean {
  if (looksLikeKey(clause)) return false;
  const words = keyWords(key);
  if (
    propertyName.test(words.join(" ")) ||
    nothingToHide.test(clause) ||
    packageVersion.test(clause) ||
    isReference(value, clause)
  ) {
    return true;
  }
  if (quoted) return false;
  const last = words.at(-1) ?? "";
  if (last.endsWith("s") && severalOfThem.test(clause)) return true;
  if (/(?:tokens?|^keys?)$/.test(last) && !words.includes("secret")) {
    return (
      amount.test(clause) ||
      describing.test(clause) ||
      wordsAboutTokens.test(clause) ||
      addressOfToken.test(clause) ||
      (last === "tokens" && countOfTokens.test(clause))
    );
  }
  // After an equals sign stands the value: DB_PASSWORD=in vino veritas.
  if (sign !== ":") return false;
  if (otherLanguage.test(words.join(" "))) return /^\S+\s+\S/.test(clause);
  return (
    (amount.test(clause) || describing.test(clause) || sentence.test(clause)) &&
    !Array.from(clause.matchAll(statedWord)).some(([, word = ""]) =>
      mayBePassword(word),
    )
  );
}

interface NamedValue {
  readonly key: string;
  readonly at: number;
  readonly sign: string;
  /** Where the value begins. */
  readonly start: number;
  readonly onNextLine: boolean;
  /** "https://example.com/reset?token=…" */
  readonly inAddress: boolean;
}

// A name of a password or a key with a sign after it, up to the value: "password: ", "API key = ", "--token=". It is
// looked for by the word that makes it one; what stands before the word is read backwards from there.
const nameAndSign = new RegExp(
  `(${oneOf(`${passwordWords} pass credential secret token bearer key url string`)}[a-z0-9_.-]{0,80}(?![a-z0-9_.-]))` +
    // "password (staging): …", but not "tokens.map((n) => …".
    "(?:\\s*\\([^\\r\\n)]{1,200}\\)(?!\\s*=>))?[\"'`]?\\s*" +
    "(?:\\*\\*|__)?\\s*(:=|=>|=(?!=)|(?<=\\w)=(?==[^\\s=])|:(?!:))(\\s*(?:\\*\\*|__)?\\s*)",
  "gi",
);
const nameBefore = new RegExp(
  "(?:^|[\\s{[(,;?&|=])(?:\\*\\*|__)?[\"'`]?(?:--?|\\$(?:env:)?)?" +
    `((?:${oneOf(keyKinds)}[ \\t]+)?(?:[a-z][a-z0-9_.-]{0,80})?)$`,
  "i",
);
const nameOnLineAbove =
  /([A-Za-z][A-Za-z0-9_.-]*)["'`]?\s*[:=]\s*[\r\n]\s*["'`]?$/;

/** The passwords and keys that have a name and a sign before them. */
function namedValues(text: string): NamedValue[] {
  const found: NamedValue[] = [];
  for (const match of text.matchAll(nameAndSign)) {
    const start = match.index + match[0].length;
    const lineBefore = (end: number) => text.slice(Math.max(0, end - 200), end);
    const before = nameBefore.exec(lineBefore(match.index))?.[1];
    if (before === undefined) continue;
    const at = match.index - before.length;
    const key = before + match[1];
    if (!isCredentialKey(key)) continue;
    const inAddress = /[?&]/.test(text.charAt(at - 1));
    // The token in the address of a badge is meant for everybody.
    if (inAddress && text.endsWith("badge.svg", at - 1)) continue;
    const onNextLine = /[\r\n]/.test(match[3] ?? "");
    if (onNextLine) {
      // "credentials:" with nothing after it, below a line such as "staging:", only opens a list.
      const above = nameOnLineAbove.exec(lineBefore(at))?.[1];
      if (above !== undefined && !isCredentialKey(above)) continue;
    }
    const sign = match[2] ?? "";
    found.push({ key, at, sign, start, onNextLine, inAddress });
  }
  return found;
}

/** "if (password==other)", but not "DB_PASSWORD==7k9!xQ2mLp", where the value itself begins with an equals sign. */
function isComparison(value: string): boolean {
  return (
    /^=(?:\$\{|-?\d+$|[&*!]?[A-Za-z_$](?:[\w$.]|->|::)*(?:$|[([?:]|&&|\|\|))/.test(
      value,
    ) && !isJumbled(value)
  );
}

/** "OpenAI(api_key=key)": in a call the bare word after the equals sign is the name of a variable, unless it looks random. */
function isArgument(text: string, { at, sign }: NamedValue, clause: string) {
  const word = /^[\w.]*/.exec(clause)?.[0] ?? "";
  return (
    sign === "=" &&
    /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\s*(?:[,)]|$)/.test(clause) &&
    !looksLikeKey(word) &&
    (isCredentialKey(word) || !isJumbled(word)) &&
    /[\w\])]\((?:(?:[^()]|\([^()]*\))*[,\s])?$/.test(
      text.slice(Math.max(0, at - nearness), at),
    )
  );
}

// Everything that is judged about a value stands in the next characters of its line, and what it belongs to in those before.
const judgedLength = 300;
const nearness = 200;
const assignedValue =
  /"([^"\r\n]{1,300})"?|'([^'\r\n]{1,300})'?|`([^`\r\n]{1,300})`?|(\$\{[^}\r\n]{1,300}\}|\{\{[^}\r\n]{1,300}\}\}|\[[^\]\r\n]{1,300}\]|<[^>\r\n]{1,300}>|[^\s"'`,;}\])]{1,300})/y;

function hasCredentialAssignment(
  text: string,
  partial: boolean,
  cut: boolean,
): boolean {
  // At the end of a piece of a file the line may go on, so it is judged with the next piece.
  const lastBreak = partial
    ? Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r"))
    : text.length;
  return namedValues(text).some((named) => {
    // The piece before has judged it, with the words before it.
    if (cut && named.at <= nearness) return false;
    if (named.start > lastBreak && text.length - named.start <= judgedLength)
      return false;
    assignedValue.lastIndex = named.start;
    const found = assignedValue.exec(text);
    if (found === null) return false;
    const quoted = found[4] === undefined;
    const value = found[1] ?? found[2] ?? found[3] ?? found[4] ?? "";
    const from = quoted ? named.start + 1 : named.start;
    const [clause = ""] = text.slice(from, from + judgedLength).split(/[\r\n]/);
    if (!quoted && isComparison(value)) return false;
    // "?token=abc" is an example, "&password=pineapple" is not.
    if (
      named.inAddress &&
      !/pass|pwd/i.test(named.key) &&
      !looksLikeKey(value, true)
    ) {
      return false;
    }
    return !(
      isPlaceholder(value) ||
      // "${DB_PASSWORD:?set it in .env}"
      (value.startsWith("?") && text.startsWith("${", named.at - 2)) ||
      isTokenSetting(text, named, clause) ||
      // A name on the next line is judged by itself.
      (named.onNextLine && value.endsWith(":") && isCredentialKey(value)) ||
      isDescription(named, value, quoted ? value : clause, quoted) ||
      (!quoted && isArgument(text, named, clause))
    );
  });
}

const plainKey = `(?:secret|token|${oneOf(keyKinds)}[ _-]?key)`;
const plainName = `\\b(?:${oneOf(passwordWords)}|pass|pw|${plainKey})["'\`]?`;
// A key in a sentence or a command, without a sign before it. It has to look like one.
const keysInText = [
  // "the password for staging is …"
  new RegExp(
    `${plainName}(?: (?:for|of|to|on|in|für|de|para) [^\\r\\n"':=]{1,40}?)?(?:\\s*:| (?:is|was|ist|war|lautet|es)(?: now| (?:changed|reset|set) to)?:?)\\s+["'\`]?([^\\s"'\`,;|()<>]+)`,
    "gi",
  ),
  new RegExp(`\\b${plainKey} +["'\`]?([^\\s"'\`,;|()<>]{16,})`, "gi"),
  // Also on the line below, as under a heading.
  new RegExp(
    `\\b${oneOf(passwordWords)}(?: +|[ \\t]*(?:\\r?\\n[ \\t]*){1,2}(?:[-*] )?)["'\`]?([^\\s"'\`,;|()<>]{8,})`,
    "gi",
  ),
  // A key without a kind, unless it is the key of a cache or a table.
  /(?<!\b(?:cache|foreign|group|hash|idempotency|lookup|object|partition|primary|public|row|sort|unique)[ _-])\bkey["'`]?(?: is\b|\s*[:=])\s*["'`]?((?=[\w-]*[a-z])[\w-]*[a-z\d]{16,})/gi,
  /(?<!\S)--[\w-]{0,80}?(?:password|passwd|token|secret|key) +["'`]?([^\s"'`,;]+)/gi,
  /\b(?:bearer|basic) +["'`]?([\w+/.~=-]{8,})/gi,
  /\bcookie: *[\w.-]+=([^\s"';]{8,})/gi,
] as const;
// In these commands and in this header it may be any word.
const secretsInCommands = [
  /\bcurl\b[^\r\n|;&]{0,300}?\s(?:-u|--user|--proxy-user)[ =]?["']?([^\s:"']+:[^\s"']+)/g,
  /\b(?:mysql|mariadb)(?:dump|admin)?\b[^\r\n|;&]{0,300}?\s-p["']?([^\s:"']+)(?=[\s"']|$)/g,
  /\bsshpass\s+-p\s*["']?([^\s"']+)/g,
  /\b[Aa]uthorization["']?\s*[:=]\s*["'`]?(?:[Bb]earer|[Bb]asic|[Tt]oken) +((?=[^\s"'`]*[A-Z\d])[\w+/.~=-]{8,})/g,
] as const;

const passwordName = new RegExp(oneOf(passwordWords), "iu");
// "Password for the admin user: pineapple", and then the line ends.
const passwordForSomebody = new RegExp(
  `\\b${oneOf(passwordWords)} (?:for|of|on|in|für|de|para) [^\\r\\n"':=,;()]{1,40}:[ \\t]+["'\`]?(\\p{L}{4,})["'\`]?[.!]?[ \\t]*(?:$|[\\r\\n])`,
  "giu",
);

// Nothing says what it is, but nobody writes such words: a long mix of small letters, capital letters and digits. It
// may be an id as well, so it counts only beside a word such as key or token. In an address it is a part of a path. A
// hash names its kind, a public SSH key begins with AAAA, and the ids of messages, runs and the like say so themselves.
const longWord = new RegExp(
  `(?<![\\w+/\\\\=.?&%@#-]|\\bh1:|;base64,)(?!sha\\d{3}-|0x[\\dA-Fa-f]{40}(?![\\dA-Za-z])|AAAA|${idKind})[A-Za-z\\d][\\w+/=-]{19,}`,
  "g",
);
// "deploy key" and "apiKey", but not "monkey".
const aboutKeys = [
  /passw(?:ord|ort|d)|passphrase|passcode|kennwort|token(?!i[sz])|secret|credential|bearer|(?<![a-z])keys?(?![a-z])/i,
  /[a-z]Keys?(?![a-z])/,
];
// In these the same words mean something else.
const notAboutKeys =
  /(?:cache|foreign|group|hash|idempotency|lookup|object|partition|primary|public|row|sort|unique)[ _-]?keys?|(?<![a-z])key (?:change|decision|fact|feature|file|finding|idea|insight|lesson|point|question|result|step|takeaway)|(?:cached|completion|context|input|max|output|prompt|reasoning|thinking|total)[ _-]?tokens?|(?:\d{3}|\d[km]) tokens?|tokens?[ _-]?(?:budget|cost|count|limit|usage|window)|passw(?:ord|ort|d)[ _-]?(?:change|field|form|input|manager|page|policy|reset|rule)/gi;
/** How far a line is indented, and its sign when it stands in a list. */
function lineStart(line: string): { indent: number; sign: string } {
  const [, indent = "", sign = ""] =
    /^(\s*)((?:[-*+•]|\d+[.)])\s)?/.exec(line) ?? [];
  return { indent: indent.length, sign: sign.replace(/\d+/, "1") };
}

/** What a word belongs to: its sentence, or its line if it is a mere label such as "- staging: …", and the title above. */
function contextOf(text: string, index: number, end: number): string {
  const from = Math.max(0, index - nearness);
  const lines = text.slice(from, index).split(/[\r\n]+/);
  const line = lines.pop() ?? "";
  const [rest = ""] = text.slice(end, end + nearness).split(/[\r\n]/);
  const sentence = `${line.split(/[.!?]\s/).at(-1)} ${rest.split(/[.!?](?:\s|$)/)[0]}`;
  const isLabel = (sentence.match(/\p{L}{2,}/gu)?.length ?? 0) <= 3;
  const own = lineStart(line);
  const titles = lines.filter((other, at) => {
    if (!/\p{L}/u.test(other) || /^\s*```/.test(other)) return false;
    // A sentence is no title of another sentence.
    if (!isLabel && /[.!?;]\s*$/.test(other)) return false;
    // The beginning of the first line may be missing.
    if (at === 0 && from > 0) return own.sign === "";
    // Another point of the same list, and what stands below it, is something else, unless it leads over to this one.
    const { indent, sign } = lineStart(other);
    return (
      /:\s*$/.test(other) ||
      indent < own.indent ||
      (indent === own.indent && (sign === "" || sign !== own.sign))
    );
  });
  return `${titles.at(-1) ?? ""}\n${isLabel ? `${line} ${rest}` : sentence}`;
}
function isRandom(word: string): boolean {
  return word.split(/[^A-Za-z\d]+/).some(
    (run) =>
      run.length >= 12 &&
      /[a-z]/.test(run) &&
      /[A-Z]/.test(run) &&
      /\d/.test(run) &&
      // Without the words, as in createHmacSha256Signature.
      run.replaceAll(/(?:[A-Z][a-z]{2,}|[a-z]{3,}|[A-Z]{3,})\d*/g, "").length >=
        6,
  );
}
function hasUnnamedKey(text: string, partial: boolean, cut: boolean): boolean {
  return Array.from(text.matchAll(longWord)).some(({ 0: word, index }) => {
    const end = index + word.length;
    // A longer one is a picture or another file. At the end of a piece of a file the words after it are missing. Where
    // the beginning has been cut off, the words before it are missing, and the piece before has judged it.
    if (
      word.length > judgedLength ||
      (cut && index <= nearness) ||
      (partial && end + judgedLength > text.length) ||
      !isRandom(word)
    )
      return false;
    const context = contextOf(text, index, end).replaceAll(notAboutKeys, "");
    return aboutKeys.some((name) => name.test(context));
  });
}

/** Words with a number after the name of a password: "Blue-Kettle-42", but not "Base-64". */
function isWordsWithNumber(value: string, before: string): boolean {
  return (
    passwordName.test(before) &&
    /^(?=.*\d)(?=.*[A-Z][a-z]{2})[\p{L}\d]+(?:[-_.][\p{L}\d]+)+[.!?]*$/u.test(
      value,
    ) &&
    !technicalWord.test(value.replaceAll(/[^\p{L}\d]/gu, ""))
  );
}

/** "user:password" as it stands in every manual, or with a variable for the password. */
function isSampleLogin(login: string): boolean {
  const password = login.slice(login.indexOf(":") + 1);
  return (
    /^(?:user(?:name)?|login):(?:pass(?:word)?|pw)$/i.test(login) ||
    isPlaceholder(password) ||
    /^\$\w+$/.test(password)
  );
}

function hasSecretInText(
  text: string,
  partial: boolean,
  cut: boolean,
): boolean {
  const some = (
    patterns: readonly RegExp[],
    isSecret: (value: string, before: string) => boolean,
  ) =>
    patterns.some((pattern) => {
      for (const match of text.matchAll(pattern)) {
        const value = match[1] ?? "";
        // At the end of a piece of a file the word may go on.
        const complete =
          !partial || match.index + match[0].length < text.length;
        if (
          (complete || value.length > judgedLength) &&
          !isPlaceholder(value) &&
          !isReference(value, value) &&
          isSecret(value, match[0].slice(0, -value.length))
        ) {
          return true;
        }
      }
      return false;
    });
  return (
    some(
      keysInText,
      (value, before) =>
        looksLikeKey(value, true) || isWordsWithNumber(value, before),
    ) ||
    some([passwordForSomebody], mayBePassword) ||
    some(secretsInCommands, (value) => !isSampleLogin(value)) ||
    hasUnnamedKey(text, partial, cut)
  );
}

/** `partial`: more of the file follows. `cut`: the beginning has been judged with the piece before. */
function stringContainsSecret(
  value: string,
  partial = false,
  cut = false,
): boolean {
  return (
    privateKeyMarker.test(value) ||
    fixedLengthKeys.some((pattern) => {
      const match = pattern.exec(value);
      return (
        match !== null &&
        (!partial || match.index + match[0].length < value.length)
      );
    }) ||
    knownKeys.some((pattern) => pattern.test(value)) ||
    Array.from(value.matchAll(credentialUri)).some(
      ([, login = ""]) => !isSampleLogin(login),
    ) ||
    hasCredentialAssignment(value, partial, cut) ||
    hasSecretInText(value, partial, cut)
  );
}

export interface SecretByteScanner {
  push(bytes: Uint8Array): boolean;
  finish(): boolean;
}

const secretByteCarryLength = 1_024;
const incompleteCredentialUri =
  /[A-Za-z][A-Za-z0-9+.-]{1,31}:\/\/[^\s/:@]*:[^\s/@]*$/;

/**
 * The part that is read again with the next piece. It begins at a line, a word or a bracket, so that no name and no
 * address is cut in two and "cache key" stays together.
 */
function carryOf(text: string): string {
  const at = text.length - secretByteCarryLength;
  const from = at - judgedLength;
  if (from <= 0) return text;
  for (const border of [
    /[\r\n]/g,
    / (?!(?:key|token)s?\b)/gi,
    /["'`{}()[\]<>;]/g,
  ]) {
    const last = Array.from(text.slice(from).matchAll(border))
      .filter(({ index }) => from + index < at)
      .at(-1);
    if (last !== undefined) return text.slice(from + last.index);
  }
  return text.slice(at);
}

export function createSecretByteScanner(): SecretByteScanner {
  let carry = "";
  let cut = false;
  let detected = false;
  return {
    push(bytes) {
      if (detected) return true;
      const text = carry + Buffer.from(bytes).toString("latin1");
      if (text.length <= secretByteCarryLength) {
        carry = text;
        return false;
      }
      const retainedAt = text.length - secretByteCarryLength;
      const incompleteUri = incompleteCredentialUri.exec(text);
      detected =
        stringContainsSecret(text, true, cut) ||
        (incompleteUri !== null && incompleteUri.index < retainedAt);
      carry = carryOf(text);
      cut ||= carry.length < text.length;
      return detected;
    },
    finish() {
      return detected || stringContainsSecret(carry, false, cut);
    },
  };
}

export function containsDetectedSecret(value: unknown): boolean {
  const pending: Array<{ readonly value: unknown; readonly key?: string }> = [
    { value },
  ];
  const visited = new WeakMap<object, number>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    if (typeof current.value === "string") {
      if (
        stringContainsSecret(current.value) ||
        (current.key !== undefined &&
          isCredentialKey(current.key) &&
          !isPlaceholder(current.value) &&
          !isTokenSetting("", { key: current.key, at: 0 }, current.value))
      ) {
        return true;
      }
      continue;
    }
    if (current.value === null || typeof current.value !== "object") continue;
    const context =
      current.key !== undefined && isCredentialKey(current.key) ? 2 : 1;
    const visitedContexts = visited.get(current.value) ?? 0;
    if ((visitedContexts & context) !== 0) continue;
    visited.set(current.value, visitedContexts | context);
    if (Array.isArray(current.value)) {
      for (const item of current.value) {
        pending.push({
          value: item,
          ...(current.key === undefined ? {} : { key: current.key }),
        });
      }
      continue;
    }
    const inheritedKey =
      current.key !== undefined && isCredentialKey(current.key)
        ? current.key
        : undefined;
    for (const [key, child] of Object.entries(current.value)) {
      if (stringContainsSecret(key)) return true;
      pending.push({
        value: child,
        key: isCredentialKey(key) ? key : (inheritedKey ?? key),
      });
    }
  }
  return false;
}
