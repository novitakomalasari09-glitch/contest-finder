# Contest Finder

**Find out whether you can enter a contest before you spend a week on the entry.**

You say what you are looking for. Every morning Contest Finder searches for open contests, checks the organizer's own pages, and messages you the ones worth your time. It only says "You can enter" when sentences on the official page back it up, and it shows you those sentences.

It runs on a [Fly.io Sprite](https://fly.io/sprites), sends messages through a Sprites Telegram connector, and was built during Hack-mas 2026.

**Try it:** [replay of a real search](https://demo--pencari-lomba--default--novita-komalasari.sprites.app). No sign-in, no AI runs, nothing is saved.

**Watch:** [the 72 second demo video](https://x.com/ovynovi91/status/2137915237617807686).

## Why

I enter AI film and game contests from Indonesia. The posts that announce them talk about prizes. The line that rules you out (country, job, fee, team size) sits in the rules, and you often find it after the work is done.

## What you get

| Stamp | Meaning |
|---|---|
| You can enter | The deadline and your country (and free entry, if you asked) are each backed by a sentence from the official page |
| Check first | Something is not proven. It tells you which part |
| Not for you | A sentence on the page rules you out, and it is highlighted |
| Closed | The submission date has passed |
| Could not read | The site blocks automated reading, so it does not guess |

A result that turns out not to be a contest is dropped without a stamp.

Then you choose. **Add to my agenda** gives you a calendar file and Telegram reminders 7, 3 and 1 day before the deadline, shown in your own time zone. **Skip** means it is not searched again. Nothing is registered or submitted for you.

## One real run

29 December 2026, asked from Indonesia: AI hackathons, film festivals and game jams, free entry only. Seven candidates came back.

| Candidate | Stamp | Why |
|---|---|---|
| Runway AI Festival 2027 | You can enter | Deadline, country, free entry and age each matched a sentence on the official pages |
| International AI Startup Challenge | Not for you | Free and open worldwide, but only for students aged 13 to 18 |
| AIGC Singapore 2026 | Closed | Deadline passed on 24 December, and entry costs USD 350 per team |
| Chicago AI Film Festival, Bali International AI Film Festival, Global Game Jam | Could not read | Their sites block automated reading |
| Jabali AI Game Jam | Dropped | Not a contest |

One out of seven got a yes. The replay demo is this run, unedited.

## How it works

```mermaid
flowchart LR
  A[Sprite automation<br/>07:00 every day] --> B[Claude searches<br/>the web]
  B --> C[Code fetches the<br/>organizer's pages]
  C --> D[Claude reports facts<br/>with quotes, no tools]
  D --> E[Code checks each quote<br/>and decides the stamp]
  E --> F[Telegram connector]
  F --> G[You: join or skip]
```

**The model reports, the code decides.** Claude returns facts and the exact sentences they came from. `lib.js` then:

- looks for each quote on the page it fetched. A quote that is not there, or is only a word or two, proves nothing;
- picks the stamp from the proven facts. The model cannot award "You can enter";
- looks up the sponsor names you want to avoid, anywhere on the page.

**Web pages are treated as untrusted.** Claude reads them with no tools, so a page that says "ignore your instructions" has nothing to use. The fetcher refuses private and `.internal` addresses on every redirect, so a link cannot reach the Sprite gateway. Commented-out and script text is removed before anything can be quoted.

**The Telegram bot token never touches the Sprite.** The code posts to `http://sprite.internal/v1/gateway/custom_api/<connector-id>/sendMessage` and the connector adds the token outside the machine.

**Your details stay out of search queries.** The "about you" line is only used when reading rules.

## What it cannot do

- It proves a quoted sentence is on the page, not that the sentence answers the question. That is why you see it highlighted.
- Rules kept in a PDF or on a page not linked as rules or FAQ are not read.
- Social posts (X, Threads, Instagram) are used as leads when web search finds them. They are never proof, and many posts are not indexed.
- A sponsor shown only as a logo can be missed.

## Run it

You need Node 20 or newer and [Claude Code](https://claude.com/claude-code) signed in to your own account. There are no packages to install.

```bash
cp wishes.example.json data/wishes.json   # edit it
node agent.js                             # one search
node server.js                            # your private page on port 8080
npm run demo                              # replay a recorded search, no AI needed
npm test
```

### On a Sprite

1. Create a Sprite, copy this folder to `/home/sprite/finder`, and sign in to `claude` there once.
2. Keep the page running:
   `fly sprites services register -s <sprite> http --port 8080 --cwd /home/sprite/finder -- bash -lc 'node server.js'`
3. In the Fly dashboard add a **Custom API** connector: base `https://api.telegram.org`, path `/bot{token}`.
4. Put `TELEGRAM_SEND_URL`, `TELEGRAM_CHAT_ID` and `PAGE_URL` in `data/telegram.env`.
5. Schedule the daily search:
   `fly sprites automations create -s <sprite> daily-hunt --cron '0 7 * * *' --timezone Asia/Makassar --exec --after sleep_if_woken --timeout 30m -- bash -lc 'cd /home/sprite/finder && . data/telegram.env && node agent.js'`

Keep the Sprite URL private. The page runs searches on your own Claude account.

## Files

| File | Job |
|---|---|
| `agent.js` | Search, read, message |
| `lib.js` | Safe fetching, quote proof, the verdict |
| `agenda.js` | Join, skip, reminders, calendar file |
| `server.js` | The private page, and the replay demo |
| `demo/` | Example wishes, the recorder and one recorded search |

MIT license. Fonts: Atkinson Hyperlegible and Bricolage Grotesque under the SIL Open Font License.
