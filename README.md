<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/toolchest-logo-on-dark.svg">
    <img src="assets/brand/toolchest-logo.svg" alt="Toolchest" width="320">
  </picture>
</p>

<p align="center"><b>The missing pieces for your monday.com boards.</b><br>Toolchest does the jobs monday.com almost does, right inside your boards: Autofill fills a column from the others, Rollup makes one report from several boards, and Repeat adds the recurring item for you. You host it, with your own monday.com API token.</p>

<p align="center">
  <a href="https://amancollective.github.io/toolchest/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#the-apps">The apps</a> ·
  <a href="#settings">Settings</a>
</p>

![Toolchest's dashboard: an Autofill rule that sets Client from the contact's email on new items, a Rollup counting 22 items across three boards with 7 late, and a Repeat rule that adds the Friday status report, next to a Client work board where Toolchest has filled in Fable & Co and Harbor Supply.](docs/example.png)

## What it does

monday.com runs your team's work, until the last 10 percent: a field that should fill itself, a report that needs three boards, a step someone repeats every Friday because no automation quite fits. Toolchest closes those gaps, one small app at a time.

1. **Run Toolchest** on your own server, with Docker or on Render.
2. **Connect monday.com** with an API token from your profile.
3. **Set a rule once.** It runs on every item from then on.

[Try the demo](https://amancollective.github.io/toolchest/app/). It runs the real code in your browser, against a made-up monday.com account with three team boards. Add an item as a teammate and watch Autofill fill in the client, then skip ahead to Friday and watch Rollup and Repeat run.

**What it doesn't do.** Toolchest isn't on the monday.com marketplace: you run it yourself and connect it with your own API token, so it can see what that account can see. It writes to text, long text, status, dropdown, date, numbers, email and link columns, and the item name; not people, files or other column types yet. It checks your boards through monday.com's API, which limits how much each account can ask for in a minute; Toolchest waits and tries again when it reaches them.

**Tested how.** The three apps, the webhooks and the dashboard are tested in [test/](test/) against a pretend monday.com account ([src/sim.js](src/sim.js)) that answers the same API calls and sends webhooks the way monday.com's documentation describes. **It hasn't been run against a real monday.com account yet.** Try it on a test board first, and please [open an issue](https://github.com/amancollective/toolchest/issues) with what you find.

## The apps

### Autofill

Fills one column from the others, on every new item, or whenever the column it reads from changes. It fills empty cells only, unless you tell it to replace what's there.

| How | Example |
| --- | --- |
| Company from email | `maya@northwind.example` gives **Northwind**. Add your own names (`fableandco.example = Fable & Co`), and leave personal addresses such as gmail.com empty. |
| Email domain | `maya@northwind.example` gives **northwind.example**. |
| Look it up in a list | A Kind of **Print** gives a Designer of **Leo**. |
| Build text from columns | `{Client}: {Name}` gives **Orbit Labs: Case study**. |
| Date plus days | Due **3 weekdays** after the item was made, or after another date. |
| Copy the value | The same value in another column. |

When Toolchest has a public address (`TOOLCHEST_PUBLIC_URL`), it asks monday.com to tell it about new items with a [webhook](https://developer.monday.com/api-reference/reference/webhooks), so cells fill within seconds. Each rule gets its own long, random webhook address. Without a public address, Autofill checks the board every 5 minutes instead. **Fill the board now** fills the items that were there before the rule.

### Rollup

One report from several boards. For each board it counts items, done, open, late (a due date before today, and not done) and stuck, and adds up a numbers column if you choose one. You say which status labels mean done and stuck. The report shows in the dashboard with a list of late items, and Rollup can keep one item on a summary board up to date, such as "This week" on a Weekly summary board. Run it by hand, or on a schedule.

### Repeat

Adds the recurring item on schedule: every hour, day, week or month, at a time in your time zone. The name and the column values can use the run's date:

| Word | Gives |
| --- | --- |
| `{date}` | 2026-12-18 |
| `{date+7}` | 2026-12-25 (any number of days, + or -) |
| `{short}` | Dec 18 |
| `{day}`, `{month}`, `{year}` | Friday, December, 2026 |
| `{week}` | 51 (the ISO week number) |

So `Friday status report, {short}` with Status `Not started` and Due `{date}` adds a ready-to-use item every Friday. Repeat doesn't add it twice if an item with the same name is already on the board. If Toolchest was off at the time, it runs when it's back on the same day; it doesn't make up days it missed.

Every run is in **History**, with what it changed, or why it didn't.

## Install it

You need [Node.js](https://nodejs.org) 22 or newer. Toolchest has no other dependencies.

**To try it on your own computer:**

```bash
git clone https://github.com/amancollective/toolchest.git
cd toolchest
npm start
```

Open [http://localhost:8080](http://localhost:8080). Without a password, the dashboard only answers on that computer, and without a public address Autofill checks boards every 5 minutes.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Set `TOOLCHEST_PUBLIC_URL` to the address Render gives you (or your own domain), so monday.com can reach Toolchest. Your rules are kept on a disk, which needs one of Render's paid plans. Sign in with the `TOOLCHEST_PASSWORD` that Render made for you, under **Environment**.

**With Docker:**

```bash
docker build -t toolchest .
docker run -d -p 8080:8080 -v toolchest-data:/data \
  -e TOOLCHEST_PASSWORD='choose-a-long-password' \
  -e TOOLCHEST_PUBLIC_URL='https://toolchest.yourcompany.com' \
  -e TOOLCHEST_TZ='America/Toronto' \
  toolchest
```

Put it on `https` behind your usual proxy (set `TOOLCHEST_TRUST_PROXY=1` if the proxy is on another machine).

**Then connect monday.com.** In monday.com, click your profile picture, then **Developers**, then **My access tokens**, and copy your token. Paste it in the dashboard, or set it as `MONDAY_TOKEN`. Toolchest acts as that person, so it can change any board they can. A monday.com admin can make a separate user for Toolchest and share only the boards it needs.

## Settings

| Setting | What it does |
| --- | --- |
| `TOOLCHEST_PASSWORD` | Your dashboard password. Needed on any server. Without it, the dashboard only answers on the computer Toolchest runs on. |
| `TOOLCHEST_PUBLIC_URL` | The `https` address monday.com can reach Toolchest at, for webhooks. Without it, Autofill checks boards every 5 minutes. |
| `MONDAY_TOKEN` | Your monday.com API token. You can paste it in the dashboard instead. |
| `MONDAY_API_VERSION` | Optional. A monday.com API version to ask for, such as `2025-04`. By default, monday.com's current one. |
| `TOOLCHEST_TZ` | The time zone for schedules when you first start, such as `Europe/London`. Change it later in Settings. Default UTC. |
| `TOOLCHEST_SECRET` | Optional. Signs your dashboard sign-in. Set a long random value so sign-ins survive restarts. |
| `TOOLCHEST_DATA_DIR` | Where your rules and history are kept. Default `./data`. |
| `TOOLCHEST_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

**What's kept.** In the data folder, `toolchest.json` holds your rules, the last 500 runs (item names and the values Toolchest set), the ids of recent webhook events, and the API token if you pasted it in the dashboard. Keep the folder private. Toolchest doesn't copy your boards.

## Making changes

```bash
npm test        # the three apps and the webhooks, against a pretend monday.com
npm run build   # copy src/ into the demo after you change it
```

See [CONTRIBUTING.md](CONTRIBUTING.md). If you've run Toolchest against a real monday.com account, an issue saying what worked is very welcome.

## Want help?

Toolchest is made by **Aman Dudeja**. If you'd like it set up for your boards, or a new app for the gap you have, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Toolchest is released under the [GNU Affero General Public Licence, version 3](LICENSE). If you offer a changed version to others as a service, you must share your changes under the same licence.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The demo's boards, people and companies are made up. monday.com is a trademark of its owner; Toolchest isn't made by monday.com or connected with it. The Toolchest name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
