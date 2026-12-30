// Is a token really the one its name says? Any contract on Arc can call itself anything, so names are compared with
// Chord's token list (matched by address) and with big launches people are waiting for.
import { TOKENS } from "./tokens.js";

// VAR: Variational's token, due on Arc on 20 January 2027 (docs.variational.io/token/usdvar, read 30 Dec 2026: no
// contract address there yet). On launch day put the address from Variational's own docs in `address`, nothing else.
export const LAUNCHES = {
  VAR: { address: null, project: "Variational", due: "2027-01-20", checked: "2026-12-30", source: "https://docs.variational.io/token/usdvar" },
};

const CONFUSE = { "а": "A", "е": "E", "о": "O", "р": "P", "с": "C", "у": "Y", "х": "X", "ѕ": "S", "і": "I", "ј": "J", "ѵ": "V", "ν": "V", "ᴠ": "V", "α": "A", "ο": "O", "ρ": "P", "τ": "T", "υ": "U", "ʀ": "R", "ᴀ": "A",
  "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T", "Х": "X", "Ѵ": "V", "Α": "A", "Β": "B", "Ε": "E", "Ζ": "Z", "Η": "H", "Ι": "I", "Κ": "K", "Μ": "M", "Ν": "N", "Ο": "O", "Ρ": "P", "Τ": "T", "Υ": "Y", "Χ": "X" };
// "$VАR " with a Cyrillic A reads as VAR here too.
export const plain = (s) => [...String(s || "").normalize("NFKD").replace(/[\p{M}\p{Cf}\s]/gu, "")].map((c) => CONFUSE[c] || c).join("").toUpperCase().replace(/[^A-Z0-9]/g, "");
const day = (d) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

// The answer to "is there a real VAR yet?", with no address given.
export function launchStatus(sym, now = Date.now()) {
  const L = LAUNCHES[plain(sym)]; if (!L) return null;
  const name = plain(sym);
  if (L.address) return { symbol: name, project: L.project, official_address: L.address, source: L.source, note: `Only this address is ${L.project}'s ${name}. Any other token with that name is a different token.` };
  const out = now >= Date.parse(L.due + "T00:00:00Z");
  return { symbol: name, project: L.project, official_address: null, due: L.due, source: L.source,
    verdict: out ? `Not confirmed yet. ${name} was due on Arc on ${day(L.due)}, but Cadence doesn't have the official address yet. Get it from ${L.project}'s own docs.`
      : `Not out yet. ${L.project} plans to launch ${name} on Arc on ${day(L.due)}, and had not published a contract address when this was last checked (${day(L.checked)}). A token called ${name} that is already on Arc isn't confirmed as ${L.project}'s.` };
}

// A warning when a token's name is one people know but its address isn't the known one. null: nothing to say.
export function nameWarning(address, symbol, name = "", now = Date.now()) {
  const a = String(address).toLowerCase(), s = plain(symbol), n = plain(name);
  if (Object.values(TOKENS).some((t) => t.addr.toLowerCase() === a)) return null;
  for (const [sym, L] of Object.entries(LAUNCHES)) {
    if (L.address && L.address.toLowerCase() === a) return null;
    if (s !== sym && !n.includes(plain(L.project)) && !s.includes(plain(L.project))) continue;
    return L.address ? `uses the name of ${L.project}'s ${sym}, but it isn't: the real one is ${L.address}`
      : now >= Date.parse(L.due + "T00:00:00Z") ? `uses the name of ${L.project}'s ${sym}, and Cadence can't confirm it's the real one: check the address in ${L.project}'s own docs`
        : `uses the name of ${L.project}'s ${sym}, which isn't due on Arc until ${day(L.due)}: don't take it for the real one`;
  }
  const hit = Object.entries(TOKENS).find(([sym]) => plain(sym) === s);
  return hit ? `uses the same name as ${hit[0]}, but it's a different token: the ${hit[0]} on Chord's list is ${hit[1].addr}` : null;
}
