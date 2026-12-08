# bot.space

A phone-first chat app for the bots on your own [Hermes](https://github.com/NousResearch/hermes-agent) install. Hermes stays the harness. bot.space is a UI plus a credential boundary: the browser talks to a small server on the Hermes machine, and only that server holds the Hermes session.

What's in it: a chat for every Bot Mode bot (with the `default` bot pinned first), live tool activity, approvals and questions, attachments, briefs (long answers as a reading page with PDF export), routines, group chats, topic threads, slash commands, Web Push notifications, and a "Live view" of every bot in one room.

## What it looks like

<p>
  <img src="docs/screenshots/home-phone.png" alt="Phone home: a Needs you card and every bot, newest first" width="260">
  <img src="docs/screenshots/brief-phone.png" alt="A brief open as its own reading page" width="260">
</p>

![A chat on desktop: a comparison table and a brief card](docs/screenshots/chat-desktop.png)

![The Live view: every bot in one room, working, asleep or waiting on you](docs/screenshots/live-desktop.png)

The screenshots use made-up bots and data.

## Before you use it

- **Single user, tailnet only.** One email and password, and no public access. It's meant to sit behind [Tailscale Serve](https://tailscale.com/kb/1312/serve), reachable only from your own devices. Don't put it on the open internet.
- **Tested only against Hermes v0.23.x on one macOS machine.** It speaks Hermes's gateway protocol, which changes between versions, so other versions may break.
- **Needs** a Hermes install with a `default` profile, run by the same OS user as bot.space. bot.space signs in to Hermes by running `hermes webapp --no-open`.
- **Bots it shows:** the profiles Hermes Desktop's Bot Mode knows about, meaning bots made in Desktop or with Add Bot in bot.space. Turning profiles that already exist into Bot Mode bots any other way is untested.
- **Node.js:** tested on v26.

## Run it

```sh
npm ci
npm run build
npm run set-password -w server   # in a real terminal: asks for email + password, writes ~/.config/bot.space/env (0600)
npm start -w server              # serves the app on http://127.0.0.1:8787
```

Then put it on your tailnet with Tailscale Serve, proxying `/` to `http://127.0.0.1:8787` (e.g. `tailscale serve --bg 8787`; check `tailscale serve --help` for your version), and set `BOTSPACE_PUBLIC_ORIGIN` to the `https://…ts.net` URL Serve gives you. Mutating requests are refused from any other origin.

Settings come from `~/.config/bot.space/env` (or the file named by `BOTSPACE_ENV_FILE`) and the environment. See `server/src/config.ts` for all of them:

| Variable | Default |
|---|---|
| `BOTSPACE_PORT` | `8787` (always bound to 127.0.0.1) |
| `BOTSPACE_PUBLIC_ORIGIN` | unset: same-origin only |
| `BOTSPACE_HERMES_BASE` | `http://127.0.0.1:9120` |
| `BOTSPACE_HERMES_BIN` | `~/.local/bin/hermes` |

To keep it running, use whatever service manager your OS has (launchd, systemd) to run `node server/dist/index.js` from the `server/` folder.

### Voice calls (optional)

The phone button in a bot's chat starts a voice call, and its Schedule tab sets one up for later. Calls use Google's [Gemini Live](https://ai.google.dev/) (model `gemini-4-live`). You talk to a Gemini voice, and it hands anything that needs real work to the bot's own chat as a `(voice) …` message, then reads the bot's answer back to you. The voice can't approve anything for the bot.

What calls need:

- **A Gemini API key** in `~/.hermes/.env`, as `GEMINI_API_KEY=…` or `GOOGLE_API_KEY=…`. bot.space reads it from there on every call, so a new key works without a restart. The key stays on the server: each call connection gets its own single-use token. Calls are billed to that key's Google account. Without a key, Start call says so.
- **HTTPS.** Browsers only allow the microphone on a secure page. Tailscale Serve covers this; a plain `http://` address doesn't.
- **Notifications on**, for scheduled calls. At the set time, bot.space sends a notification with a Start call button. On iPhone, which shows no notification buttons, tapping the notification opens the call. Either way, one more tap starts the audio, because browsers only open the mic after a tap.

What you say, and the bot answers that get read back, pass through Google. Your files and the bot's tools stay on your machine. Calls end after 30 minutes.

### What your bots know about bot.space

`hermes/skills/` holds two Hermes skills: `bot-space` tells a bot what the app is and what you can do in it (calls, routines, threads and the rest), so it can answer "can I call you?", and how to answer a `(voice)` request; `bot-space-brief` teaches the brief format. The server installs both on every start, into `~/.hermes/skills/` and each profile's `skills/` folder (set `BOTSPACE_HERMES_HOME` if Hermes lives elsewhere), and again after Add Bot. It writes only files that differ, so an update to bot.space updates the skills too. Don't edit the installed copies: they're overwritten on the next start.

## Develop

```sh
npm test                      # server tests
cd web && npm test            # web tests
npx tsc --noEmit -p server && npx tsc --noEmit -p web
```

## License

MIT, see `LICENSE`. `web/LICENSE-hermes` covers the parts adapted from Hermes (MIT, Nous Research).
