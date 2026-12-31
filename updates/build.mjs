// Builds the Updates page and its feed from updates.json. Run: node updates/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
const dir = new URL(".", import.meta.url), SITE = "https://undercurrent-works.pages.dev";
const data = JSON.parse(readFileSync(new URL("updates.json", dir), "utf8"));
const APPS = {
  reef: ["Reef", "/logos/reef.svg", "https://reefdex.fyi"], nodal: ["Nodal", "/logos/nodal.svg", "https://nodaldex.fyi"],
  handshake: ["Handshake", "/logos/handshake.svg", "https://handshakeotc.fyi"], kitchen: ["The Kitchen", "/logos/kitchen.svg?v=2", "https://cookedmeme.fyi"],
  sonar: ["Reef Sonar", "/logos/reef.svg", "https://reefdex.fyi/alerts/"], all: ["All apps", "/undercurrent-mark.svg", SITE],
};
const KINDS = ["New", "Better", "Fix", "Security"];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const slug = (u) => u.date + "-" + u.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const day = (d, o) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { timeZone: "UTC", ...o });
const seen = new Set();
for (const u of data.updates) {
  if (!/^\d{4}-\d\d-\d\d$/.test(u.date) || !APPS[u.app] || !KINDS.includes(u.kind) || !u.title || !u.text || !/^https:\/\//.test(u.url)) throw new Error("Bad entry: " + JSON.stringify(u));
  if (seen.has(slug(u))) throw new Error("Two entries with the same date and title: " + u.title);
  seen.add(slug(u));
}
const list = [...data.updates].sort((a, b) => b.date.localeCompare(a.date)); // newest first; same day keeps the file's order
const last = list[0].date;

const months = [...new Set(list.map((u) => u.date.slice(0, 7)))].map((m) => `
    <section class="month"><h2>${day(m + "-01", { month: "long", year: "numeric" })}</h2>
      <ol>${list.filter((u) => u.date.startsWith(m)).map((u) => `
        <li id="${slug(u)}" data-app="${u.app}"><time datetime="${u.date}">${day(u.date, { day: "numeric", month: "short" })}</time>
          <div><p class="meta"><img src="${APPS[u.app][1]}" alt="" width="20" height="20" loading="lazy">${APPS[u.app][0]}<span class="k k${u.kind}">${u.kind}</span></p>
            <h3><a href="${esc(u.url)}">${esc(u.title)}</a></h3><p>${esc(u.text)}</p></div></li>`).join("")}
      </ol></section>`).join("");
const now = data.now.map((n) => `
      <article><h3><img src="${APPS[n.app][1]}" alt="" width="26" height="26">${APPS[n.app][0]}</h3>${n.facts.map((f) => `<p>${esc(f)}</p>`).join("")}
        <dl>${Object.entries(n.contracts).map(([k, v]) => `<dt>${esc(k)}</dt><dd><code>${v}</code></dd>`).join("")}</dl><p class="st">${esc(n.status)}</p></article>`).join("");
const DESC = "Every change to Reef, Nodal, Handshake, the Kitchen and Reef Sonar on BlockDAG (chain 1404), with dates, current versions and contract addresses.";

writeFileSync(new URL("index.html", dir), `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark"><meta name="theme-color" content="#0A1612">
<title>Updates · Undercurrent Works</title>
<link rel="canonical" href="${SITE}/updates/">
<meta name="description" content="${DESC}">
<meta property="og:title" content="Updates from Undercurrent Works"><meta property="og:description" content="${DESC}">
<meta property="og:image" content="${SITE}/og-card.jpg?v=4"><meta property="og:url" content="${SITE}/updates/"><meta property="og:type" content="website">
<meta name="twitter:card" content="summary_large_image">
<link rel="alternate" type="application/rss+xml" title="Undercurrent Works updates" href="/updates/feed.xml">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Public+Sans:wght@400;500;600&family=Spectral:wght@500;600;700&display=swap" rel="stylesheet">
<!-- Made by build.mjs from updates.json: change those, not this file. -->
<style>
:root{--paper:#0A1612;--sheet:#10201B;--ink:#E8EFEC;--ink2:#C9D7D1;--muted:#9CB1A8;--rule:#22392F;--green:#3CC897;--gold:#D9B45A}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:radial-gradient(ellipse 900px 520px at 10% -10%,#163A2E 0%,transparent 60%),var(--paper);background-repeat:no-repeat;background-color:var(--paper);color:var(--ink);font:400 16.5px/1.6 "Public Sans",system-ui,sans-serif}
a{color:var(--green)}a:focus-visible,button:focus-visible{outline:3px solid var(--green);outline-offset:3px;border-radius:4px}
.wrap{max-width:1060px;margin:0 auto;padding:0 24px}
h1,h2,h3{font-family:"Spectral",Georgia,serif;font-weight:600;line-height:1.2;margin:0;letter-spacing:-.01em}
.top{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;padding:22px 0}
.brand{font-family:"Spectral",Georgia,serif;font-weight:700;font-size:20px;color:var(--ink);text-decoration:none}.brand span{color:var(--gold)}
.top nav{display:flex;gap:22px;font-size:15px}.top nav a{color:var(--muted);text-decoration:none}.top nav a:hover,.top nav a[aria-current]{color:var(--ink)}
h1{font-size:clamp(36px,6vw,54px);margin-top:34px}
.lede{color:var(--ink2);font-size:18px;max-width:660px;margin:14px 0 0}
.feeds{margin:16px 0 0;color:var(--muted);font-size:15.5px}
.lead2{font-size:26px;margin:52px 0 4px}.lead2+p{margin:0 0 18px;color:var(--muted)}
.now{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.now article{background:var(--sheet);border:1px solid var(--rule);border-radius:14px;padding:20px 22px}
.now h3{display:flex;align-items:center;gap:10px;font-size:21px;margin-bottom:8px}.now p{margin:0 0 6px;color:var(--ink2);font-size:15.5px}
.now dl{margin:12px 0 10px;font-size:14px}.now dt{color:var(--muted)}.now dd{margin:0 0 6px}.now code{font-size:13px;overflow-wrap:anywhere;color:var(--ink)}
.now .st{color:var(--gold);font-size:14px;margin:0}
.pick{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 8px}
.pick button{background:transparent;border:1px solid var(--rule);color:var(--ink2);border-radius:999px;padding:8px 16px;font:500 15px "Public Sans",sans-serif;cursor:pointer}
.pick button:hover{border-color:var(--green)}.pick button[aria-pressed=true]{background:var(--green);border-color:var(--green);color:#06140F}
.month h2{font-size:22px;margin:34px 0 4px}.month ol{list-style:none;margin:0;padding:0}
.month li{display:grid;grid-template-columns:84px minmax(0,1fr);gap:18px;padding:20px 0;border-top:1px solid var(--rule);scroll-margin-top:20px}
.month time{color:var(--muted);font-size:15px;padding-top:1px;font-variant-numeric:tabular-nums}
.meta{display:flex;align-items:center;gap:8px;margin:0;font-size:14.5px;color:var(--muted)}
.k{margin-left:4px;padding-left:12px;border-left:1px solid var(--rule)}.kSecurity{color:var(--gold)}
.month h3{font-size:20px;margin:5px 0 4px}.month h3 a{color:var(--ink);text-decoration:none}.month h3 a:hover{color:var(--green);text-decoration:underline;text-underline-offset:4px}
.month div>p:last-child{margin:0;color:var(--ink2);max-width:680px}
[hidden]{display:none!important}
footer{display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px 24px;border-top:1px solid var(--rule);margin-top:44px;padding:22px 0 40px;color:var(--muted);font-size:14px}
@media (max-width:760px){.now{grid-template-columns:minmax(0,1fr)}}
@media (max-width:560px){.wrap{padding:0 18px}.month li{grid-template-columns:minmax(0,1fr);gap:4px;padding:18px 0}.top nav{gap:18px}.now article{padding:18px}.now code{font-size:11.5px}}
</style>
</head>
<body>
<div class="wrap">
  <header class="top"><a class="brand" href="/"><img src="/undercurrent-mark.svg" alt="" width="28" height="28" style="vertical-align:-7px;margin-right:9px">Undercurrent <span>Works</span></a>
    <nav aria-label="Site"><a href="/#work">Projects</a><a href="/updates/" aria-current="page">Updates</a><a href="/#contact">Contact</a></nav></header>
  <main>
    <h1>Updates</h1>
    <p class="lede">What's new on Reef, Nodal, Handshake, the Kitchen and Reef Sonar, our apps on BlockDAG (chain 1404).</p>
    <p class="feeds">Follow along: <a href="/updates/feed.xml">RSS feed</a> or <a href="/updates/updates.json">data file</a>. Last update: ${day(last, { day: "numeric", month: "long", year: "numeric" })}. For our apps on Arc, see <a href="https://chordotc.com/shipped/">Chord's list</a>.</p>
    <h2 class="lead2">Right now</h2><p>The current version of each app, to check facts against.</p>
    <div class="now">${now}
    </div>
    <h2 class="lead2">What changed</h2><p>Newest first.</p>
    <div class="pick" id="pick" role="group" aria-label="Show one app" hidden><button type="button" data-a="" aria-pressed="true">Everything</button>${["reef", "nodal", "handshake", "kitchen", "sonar"].map((a) => `<button type="button" data-a="${a}" aria-pressed="false">${APPS[a][0]}</button>`).join("")}</div>${months}
  </main>
  <footer><span>&copy; 2026&ndash;2027 Undercurrent Works</span><span><a href="/status/">Service status</a> &middot; <a href="/security-review/">Security review</a> &middot; <a href="https://github.com/undercurrent-works">GitHub</a></span><span>Nothing here is financial, investment or legal advice.</span></footer>
</div>
<script>
(function () {
  var pick = document.getElementById("pick"); pick.hidden = false;
  pick.addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (!b) return;
    pick.querySelectorAll("button").forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
    document.querySelectorAll(".month").forEach(function (m) {
      var n = 0;
      m.querySelectorAll("li").forEach(function (l) { var a = l.dataset.app, on = !b.dataset.a || a === b.dataset.a || (a === "all" && b.dataset.a !== "sonar"); l.hidden = !on; if (on) n++; });
      m.hidden = !n;
    });
  });
})();
</script>
</body>
</html>
`);

writeFileSync(new URL("feed.xml", dir), `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<title>Undercurrent Works updates</title>
<link>${SITE}/updates/</link>
<atom:link href="${SITE}/updates/feed.xml" rel="self" type="application/rss+xml"/>
<description>${DESC}</description>
<language>en</language>
<lastBuildDate>${new Date(last + "T00:00:00Z").toUTCString()}</lastBuildDate>
${list.map((u) => `<item><title>${esc(APPS[u.app][0] + ": " + u.title)}</title><link>${SITE}/updates/#${slug(u)}</link><guid isPermaLink="false">uw-${slug(u)}</guid><pubDate>${new Date(u.date + "T00:00:00Z").toUTCString()}</pubDate><category>${esc(APPS[u.app][0])}</category><category>${u.kind}</category><description>${esc(u.text + " " + u.url)}</description></item>`).join("\n")}
</channel>
</rss>
`);
console.log(`${list.length} updates, newest ${last}`);
