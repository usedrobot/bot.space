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

### Briefs skill

`hermes/skills/bot-space-brief/` is a Hermes skill that teaches bots the brief format. Copy it into `~/.hermes/skills/`, and into each profile's `skills/` folder.

## Develop

```sh
npm test                      # server tests
cd web && npm test            # web tests
npx tsc --noEmit -p server && npx tsc --noEmit -p web
```

## License

MIT, see `LICENSE`. `web/LICENSE-hermes` covers the parts adapted from Hermes (MIT, Nous Research).
