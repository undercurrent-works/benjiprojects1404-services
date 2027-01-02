# Reef Sonar

Alerts for BlockDAG chain 1404 (community side), posted to a Telegram channel and any number of Discord servers.

Every minute it reads the chain and posts:

| Alert | When |
|---|---|
| 🚨 Liquidity pulled | Both sides of a Reef pool fall 50%+ in about a minute (pools over 10,000 BDAG) |
| 📉 Price crash | A Reef pool's price falls 20%+ in about a minute |
| 🆕 New Reef pool / 🍳 Kitchen launch | A pool is created on Reef, or a token is launched on The Kitchen |
| 🐋 Big buy / sell | A Reef swap of 250,000+ BDAG, or 5%+ of the pool's BDAG side (and at least 10,000 BDAG) |
| 🤝 / ✅ Handshake | An OTC offer is made, or filled (an offer for one wallet is told only to that wallet) |
| 🔒 / ⏳ / 🔓 Reef Lock | LP is locked, a lock unlocks within 24 hours, or a lock is withdrawn |
| ⛓️ / 🟢 Chain health | No new block for 5 minutes, and when blocks start again |

Each pool alarm fires at most once an hour per pool. The thresholds are in `src/alerts.js` (`RULES`).

**Read-only.** No wallet, no keys, nothing signed or sent on-chain. It reads public nodes and Reef's public API.

## Personal alerts (a private chat with the bot)

Anyone can open [@reefsonar_bot](https://t.me/reefsonar_bot) and follow:

| What | How | They hear about |
|---|---|---|
| A token with a pool on Reef | its name or address, or a button on Reef | price moves of 5% or more, big trades (or every trade), liquidity added or pulled, locks, OTC offers |
| Any wallet | its address, or a button on Reef | its trades on Reef, BDAG and tokens in and out, its Handshake offers and limit orders filled, a private offer or counter-offer made to it, a lock opening within 24 hours |
| A price | `REEF 200` | once, when the price is reached |

A link can do it in one tap: `https://t.me/reefsonar_bot?start=t_<token>` follows a token, `w_<wallet>` a wallet and
`p_<token>_<price>` waits for a price (with `-` for the decimal point: `p_0x…_0-0005`). Reef's own buttons use these.

`/list` shows what they follow, `/stop REEF` stops one thing, `/stop` stops everything and deletes it. In private chats
only; groups have their own command, see below.

- **What's kept:** the chat's number, what it follows and since when, in the D1 table `follows`. No name, no username, no
  messages. Blocking the bot deletes it too. The status page shows how many people and wallets there are, never which.
  `/privacy` says all this in the chat.
- **Messages:** one a minute at most for each person, with everything that happened in it. A token's price moves count from
  the last message about it, and there are at least 10 minutes between two (a move of 20%+ in a pool over 10,000 BDAG goes
  out at once). BDAG coming and going in a wallet is added up for 5 minutes. Changes under 1 BDAG are left out.
- **Limits:** 10 tokens, 5 wallets and 10 prices for each chat, and 300 different wallets in all (balances are read for
  about 100 a minute).
- **Safety:** a message that looks like a private key or a recovery phrase is deleted at once and never kept. Token names
  lose the characters that would make them links (`claim-now.com` becomes `claim-now com`), here and in the channel.
- **Free plan:** a run can make 50 outside requests. Messages that don't fit wait in the table `outbox` for the next
  minute, an hour at most. With several hundred people following the same token, the last ones hear a few minutes later.

Nothing to set up: on the first run after a deploy the Worker tells Telegram to deliver messages to
`https://data.reefdex.fyi/telegram`, with a random secret it makes itself and keeps in D1. Requests without that secret
get a 404. To change the bot's menu or description, edit `PROFILE` in `src/personal.js` and raise `HOOK_V` in `src/index.js`.
The bot also takes the channel's picture then, so change the picture in the channel first.

Keep it a plain chat bot, with ordinary links. Telegram only allows TON in Mini Apps and the bots behind them
([rules](https://core.telegram.org/bots/blockchain-guidelines)), so a `web_app` button here would break them.

## In a project's own group

Add the bot to a Telegram group and an admin sends `/sonar REEF` (or `/sonar` and an address). One token for each group.
It posts every trade from 10 BDAG, price moves of 5% or more, liquidity pulled, locks and OTC offers, and on Mondays from
09:00 UTC a summary of last week's trades (nothing after a week without any). It's free.

- **Who decides:** only the group's admins, checked with Telegram each time. Everyone else can send `/sonar` to see it.
- **What it reads:** only `/sonar`. Leave "group privacy" on in @BotFather, so Telegram doesn't pass on anything else. "Allow
  groups" must be on there too (it is unless someone turned it off).
- **What's kept:** the group's number, its topic, the token and the setting. Removing the bot deletes it.
- **A token's own button:** `https://t.me/reefsonar_bot?startgroup=t_<token>` adds the bot and picks the token in one go.
- **Limits:** 200 groups. A message goes to the topic where `/sonar` was sent. Groups share the 50 outside requests a minute
  with everyone else, and what doesn't fit goes a minute later.
- The code is `src/groups.js`; the words people see are there too. Nothing is ever sold in the bot: Telegram wants its own
  Stars for that.

## Big Swell (11 January to 8 February 2027)

Reef's four-week REEF reward for trading, coming back and providing liquidity. The page is
[reefdex.fyi/swell](https://reefdex.fyi/swell/); this Worker works out the cards.

- **The rules** are plain functions at the top of `src/swell.js`, with the numbers in `SWELL` and a test for each in
  `test/swell.test.js`.
- **What it reads:** the trades above, and liquidity added and taken out (the pools' `Mint` and LP `Transfer` events, kept
  in the D1 table `swell_lp`). Both are public on the chain. It has its own place in the chain, so an outage is caught up.
- **`/api/swell`** gives every card, the shared pot and what each full card gets so far. It's worked out every five
  minutes, and once more an hour after the end (`final: true`).
- **It can't pay anyone.** The final list is checked by hand (linked wallets count as one) before any REEF moves.
- Outside those dates it does nothing.

## Trade history (for the Reef Terminal)

Every Reef swap is also stored, with the pool's price right after it (from the pair's Sync event), the trader (the
wallet that sent the transaction) and the block time. After the first deploy it backfills older trades, 40,000 blocks
a minute, down to Reef's first block (22,286,446, 24 Sep 2026), then stops. Served at `data.reefdex.fyi`:

| Endpoint | Returns |
|---|---|
| `/api/scoreboard?days=30` | real use, day by day (no prices): Reef swaps, traders, BDAG volume, fees and new pools per UTC day, this week vs last, all-time totals, and the most traded pools of the last 30 days; plus chain-wide counts from the BlockDAG explorer with whether it is in sync with the chain |
| `/api/terminal` | every Reef pool: price, change over 5m/1h/4h/24h, volume, buys/sells, liquidity, FDV, LP locked or burned, age (refreshed each minute) |
| `/api/race?limit=30` | the weekly Kitchen race: for each Reef pool, how many different wallets bought it this week (Monday 00:00 UTC to Monday), with buys and BDAG bought; plus last week's final order. Sells and repeat buys by the same wallet don't add |
| `/api/early?pair=0x…&blocks=10` | early buyers: the wallets that bought a pool in its first blocks (block 0 is the block the pool was made, so a same-block buy is usually a bundled or bot buy), one row per wallet with its first block, buys, BDAG spent and tokens bought. `sameBlock` counts the block-0 wallets. Up to 100 blocks (about 50 seconds). |
| `/api/candles?pair=0x…&tf=5m\|15m\|1h\|4h\|1d&limit=300` | OHLC candles in BDAG, each opening at the previous close, with volume |
| `/api/trades?pair=0x…&limit=50` | the latest trades in a pool, newest first |

Prices and volumes are in BDAG.

## Deploy (Cloudflare free plan)

From `reef-sonar/`:

```bash
npx wrangler d1 create reef-sonar        # paste the database_id it prints into wrangler.toml
npx wrangler secret put TELEGRAM_BOT_TOKEN   # from @BotFather
npx wrangler secret put TELEGRAM_CHAT_ID     # e.g. @reefsonar (the bot must be an admin of the channel)
npx wrangler secret put DISCORD_WEBHOOKS     # optional: webhook URLs, comma-separated
npx wrangler deploy
```

The first run posts a hello to every destination and starts watching from that block (it doesn't replay old events).
Whenever a new destination is added, it says hello there too. `GET /` on the Worker shows the last run.

## Adding a Discord server

A server admin makes a webhook (Server Settings → Integrations → Webhooks → New Webhook, pick the channel, Copy
Webhook URL) and sends the URL privately. Add it to `DISCORD_WEBHOOKS` (comma-separated with any others) with
`npx wrangler secret put DISCORD_WEBHOOKS`. A webhook URL lets anyone who has it post in that channel, so it's kept
as a secret and never committed or posted publicly. Deleting the webhook in Discord stops the alerts at once.

## Tests

`npm test`: the alarm rules, message formatting, ABI decoding (including a real Kitchen launch log), a full run against a
fake chain, Telegram and Discord (`test/net.js`), and personal alerts: the chat, and one minute after another.
