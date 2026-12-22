# Contributing to Toolchest

Thanks for helping. Toolchest is for teams who run their work on monday.com and keep hitting the last 10 percent that its automations don't do. New apps are welcome when they do one job inside the board. If you've run Toolchest against a real account, a note on what worked and what didn't is very welcome.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Toolchest uses only what comes with Node.

```bash
npm run dev     # the dashboard at http://localhost:8080
npm test        # the three apps, against a pretend monday.com
npm run build   # after changing src/, copy it into the demo
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the webhook monday.com calls, and the dashboard. |
| `src/monday.js` | Talking to monday.com's API: items, columns, changes, new items and webhooks. |
| `src/values.js` | Reading a column's value as plain text, and writing one in the shape each column type needs. |
| `src/autofill.js` | Autofill: fill a column from the others. |
| `src/rollup.js` | Rollup: one report from several boards. |
| `src/repeat.js` | Repeat: add the recurring item. |
| `src/schedule.js` | When scheduled runs are due, in your time zone. |
| `src/store.js` | Your rules, runs and history, kept in one file. |
| `src/sim.js` | A pretend monday.com account, for the tests and the demo. |
| `site/app/` | The dashboard. Also the demo. |
| `test/` | Tests using Node's built-in test runner. |

## Guidelines

- **One app, one job.** Each app fixes one gap inside the board.
- **Never overwrite by surprise.** Autofill fills empty cells unless you say otherwise.
- **Say what happened.** Every run is in the history, with what it changed or why it didn't.
- **No dependencies.** Toolchest uses only Node.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
