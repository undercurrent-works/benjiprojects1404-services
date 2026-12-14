// Token profiles and community takeovers (Dec 2026). Pure helpers, no network, so they can be unit-tested.
//
// A profile is a short description plus website, X and Telegram for a token on chain 1404. The token's creator
// (via the Kitchen), its owner() or an admin can set it, as with logos. A community takeover (CTO) lets a holder
// manage the profile of a Kitchen token whose creator has gone quiet:
//   1. the creator hasn't changed the logo or profile for INACTIVE_DAYS (if never, counted from when its Reef pool
//      was created), so only Kitchen tokens with a Reef pool can be claimed;
//   2. the claiming wallet holds at least MIN_SHARE of the supply, not counting the Reef pool or burned tokens;
//   3. the claim shows as pending for NOTICE_DAYS, and the creator or an admin can cancel it;
//   4. then, if the holding still qualifies, the claimant manages the profile and logo. The creator can take it
//      back at any time by signing.
// Everything is a signed message: no transaction, no gas, nothing held.

export const INACTIVE_DAYS = 30;
export const NOTICE_DAYS = 7;
export const MIN_SHARE_BPS = 200; // 2%
export const DAY = 86400;

const MAX_DESC = 280;

// Returns { ok: true, profile } with cleaned fields, or { ok: false, error }.
export function cleanProfile(input) {
  const p = input && typeof input === "object" ? input : {};
  const str = (v) => (v == null ? "" : String(v)).replace(/[\u0000-\u0008\u000b-\u001f\u007f​-‏‪-‮⁦-⁩]/g, "").trim();
  const description = str(p.description).replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
  if (description.length > MAX_DESC) return { ok: false, error: `description is ${description.length} characters; the limit is ${MAX_DESC}` };
  let website = str(p.website);
  if (website) {
    let u;
    try { u = new URL(website); } catch { return { ok: false, error: "website must be a full https:// link" }; }
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".") || website.length > 120)
      return { ok: false, error: "website must be a plain https:// link of up to 120 characters" };
    website = u.origin + (u.pathname === "/" ? "" : u.pathname);
  }
  const x = str(p.x).replace(/^@/, "").replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, "").replace(/\/.*$/, "");
  if (x && !/^[A-Za-z0-9_]{1,15}$/.test(x)) return { ok: false, error: "X handle should be letters, numbers or _ (up to 15)" };
  const telegram = str(p.telegram).replace(/^@/, "").replace(/^https?:\/\/(t\.me|telegram\.me)\//i, "").replace(/\/.*$/, "");
  if (telegram && !/^[A-Za-z0-9_]{5,32}$/.test(telegram)) return { ok: false, error: "Telegram should be a public username or group name (5 to 32 letters, numbers or _)" };
  return { ok: true, profile: { description, website, x, telegram } };
}

// Stable text for the signature: the page shows exactly what the wallet signs.
export const profileText = (p) => `Description: ${p.description.replace(/\n/g, " / ") || "-"}\nWebsite: ${p.website || "-"}\nX: ${p.x ? "@" + p.x : "-"}\nTelegram: ${p.telegram ? "@" + p.telegram : "-"}`;
export const profileMessage = (chain, token, p, time) => `Set token profile\nChain: ${chain}\nToken: ${token.toLowerCase()}\n${profileText(p)}\nTime: ${time}`;
export const claimMessage = (chain, token, time) =>
  `Community takeover claim\nChain: ${chain}\nToken: ${token.toLowerCase()}\nI hold at least ${MIN_SHARE_BPS / 100}% of this token and want to manage its Reef profile and logo.\nTime: ${time}`;
export const cancelMessage = (chain, token, time) => `Cancel community takeover\nChain: ${chain}\nToken: ${token.toLowerCase()}\nTime: ${time}`;

// When a token becomes claimable: INACTIVE_DAYS after the later of its pool's creation and the creator's last change.
export function eligibleFrom(poolCreated, lastCreatorChange) {
  if (!poolCreated) return null;
  return Math.max(poolCreated, lastCreatorChange || 0) + INACTIVE_DAYS * DAY;
}

// State of a stored claim at time `now`: "pending" (notice running), "due" (notice over, holding to re-check),
// "active" (takeover in force), or null.
export function ctoState(cto, now) {
  if (!cto) return null;
  if (cto.activeSince) return "active";
  return now >= cto.claimedAt + NOTICE_DAYS * DAY ? "due" : "pending";
}

// Share of the counted supply, in basis points. Supply excludes the Reef pool and burn addresses.
export function shareBps(balance, totalSupply, excluded) {
  const counted = BigInt(totalSupply) - BigInt(excluded);
  if (counted <= 0n) return 0;
  return Number((BigInt(balance) * 10000n) / counted);
}
