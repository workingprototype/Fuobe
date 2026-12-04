/** Mail domains people use most, most used first (a tie goes to the earlier one). */
const DOMAINS = [
  "gmail.com",
  "yahoo.com",
  "hotmail.com",
  "outlook.com",
  "icloud.com",
  "live.com",
  "aol.com",
  "msn.com",
  "me.com",
  "mac.com",
  "ymail.com",
  "email.com",
  "foxmail.com",
  "googlemail.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "mail.com",
  "gmx.com",
  "gmx.de",
  "web.de",
  "yandex.com",
  "yandex.ru",
  "mail.ru",
  "zoho.com",
  "rediffmail.com",
  "qq.com",
  "163.com",
  "126.com",
  "hotmail.co.uk",
  "yahoo.co.uk",
  "yahoo.co.in",
  "outlook.in",
  "hotmail.fr",
  "yahoo.fr",
  "comcast.net",
  "att.net",
  "verizon.net",
  "sbcglobal.net",
  "fastmail.com",
  "hey.com",
];

/** Endings that are slips of common ones (none of them is a real top-level domain). */
const TLD_FIX: Record<string, string> = {
  con: "com",
  cmo: "com",
  ocm: "com",
  vom: "com",
  xom: "com",
  cpm: "com",
  cim: "com",
  comm: "com",
  coom: "com",
  nte: "net",
  nett: "net",
  ogr: "org",
  orgg: "org",
};

/** Edit distance where swapping two neighbouring letters counts as one edit. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/**
 * Whether `c` is a fair guess for a typed `domain`. The same name with another country ending is a real address of its
 * own (hotmail.it, yahoo.co.id), so only a slip in the ending itself counts (gmail.co, gmail.con).
 */
function fairGuess(domain: string, c: string): boolean {
  const [name, ...rest] = domain.split(".");
  const [cName, ...cRest] = c.split(".");
  if (name !== cName) return true;
  const tld = rest.at(-1) ?? "";
  const cTld = cRest.at(-1) ?? "";
  if (tld.length === 2 && cTld.length === 2 && tld !== cTld) return false;
  return editDistance(rest.join("."), cRest.join(".")) <= 1 || Object.hasOwn(TLD_FIX, tld);
}

/**
 * The address with a likely slip in its domain fixed ("name@gmial.com" -> "name@gmail.com"), or null when it looks right
 * or isn't close to a common domain. Only the part after @ changes. Short domains get one edit, longer ones two.
 */
export function suggestEmail(email: string): string | null {
  const at = email.trim().lastIndexOf("@");
  if (at < 1) return null;
  const local = email.trim().slice(0, at);
  const domain = email.trim().slice(at + 1).toLowerCase();
  if (!domain || DOMAINS.includes(domain)) return null;
  const most = domain.length >= 8 ? 2 : 1;
  let best: string | null = null;
  let bestD = most + 1;
  for (const c of DOMAINS) {
    const dist = editDistance(domain, c);
    if (dist < bestD && fairGuess(domain, c)) {
      best = c;
      bestD = dist;
    }
  }
  if (best) return `${local}@${best}`;
  const dot = domain.lastIndexOf(".");
  const end = domain.slice(dot + 1);
  const tld = dot > 0 && Object.hasOwn(TLD_FIX, end) ? TLD_FIX[end] : undefined;
  return tld ? `${local}@${domain.slice(0, dot + 1)}${tld}` : null;
}
