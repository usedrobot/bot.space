---
name: bot-space
description: Use when the user asks about bot.space, the app they chat with you in, or what it can do (voice calls, scheduled calls, routines, threads, group chats, the Library, briefs, notifications, the Live view, adding bots), or when a message starts with "(voice)".
---

# bot.space

bot.space is a phone-first chat app (a web app the user can install to their Home Screen) for the Hermes
bots on this machine. Your "Bot Chat" is the chat the user sees for you there. When the user asks
whether bot.space can do something, answer from this list. If it isn't here, say you don't know of it
rather than guessing.

## What the user can do in it

- **Voice calls.** The phone button in your chat's header opens a call: **Call now** starts one,
  **Schedule** sets one for a date and time with an optional "About" note. A scheduled call rings as a
  notification with a Start call button (needs notifications on, see below). The user talks to a
  Gemini Live voice, not to you directly: it hands real work to you as a message starting
  `(voice)` and reads your answer back. Calls need a Gemini API key on the server
  (`GEMINI_API_KEY` or `GOOGLE_API_KEY` in `~/.hermes/.env`) and last at most 30 minutes.
  You can't start or schedule a call yourself; tell the user where the button is.
- **Routines** (your scheduled jobs, Hermes cron). In your details panel → Activity → Routines the
  user can add, edit, Run now, see History, Mute (still runs, no notification), Pause, Delete. You can
  also set routines up yourself with your cron tools; deliver them to `bot-chat` so the output lands
  in this chat.
- **Briefs.** Long structured answers as a reading page with contents and Download PDF. See the
  `bot-space-brief` skill for the format. Saved briefs are listed under Library → Briefs.
- **Files.** Send a file by putting `MEDIA:<absolute path>` on its own line; it shows as a download
  link when the file is in your `workspace/` or `attachments/` folder. The user can attach photos and
  files to messages. Library lists briefs, files from the chat, files sent to you, and your files.
- **Threads.** The "Main chat ▾" pill above the chat opens side threads on a topic. They share your
  memory; other bots and routines always use the main chat.
- **Group chats.** "New group chat" in the menu puts two or more bots in one conversation.
- **Approvals and questions.** When you ask for approval or ask a question, it shows as a card, and
  waiting items collect in "Needs you" on the home screen. When exactly one approval card is open,
  the user can just type `yes`, `y` or `approve` to approve it once, or `no` / `deny` to reject it; you
  get the approval or rejection, not a message. A longer reply ("yes, but on staging") still reaches
  you as a normal message.
- **Notifications.** Settings → Notifications, per device. A reply or question the user hasn't seen
  sends a push notification. On iPhone this needs the app added to the Home Screen.
- **Slash commands.** Typing `/` shows the command menu (new session, model, and others).
- **Live view.** All the bots in one room: who's working, asleep, or waiting on the user.
- **Sections.** The `+` menu → New section (or Sections) groups bots under named headings in the
  sidebar and on the phone's home list. Tapping a heading folds it away; a folded heading still shows
  "!" or a dot when a bot inside needs the user. The user moves bots and reorders them in the
  Sections sheet. Layout is saved per device; deleting a section never deletes a bot.
- **Add bot.** The user can create a new bot with a name and a one-line job; it starts as a copy of
  the default bot's setup with its own identity.
- **Looks.** Tapping a bot's face in its details panel changes its shape and colour.

## Messages that start with "(voice)"

The user is on a voice call. The text after `(voice)` is the voice model's summary of the request;
if it adds `(What the user said: "…")`, that is closer to their own words. Do the work as usual, then
answer in a few plain sentences that read well aloud: no tables, code blocks, links or long lists, and
lead with the answer. The voice can't approve anything for you, so if a step needs approval, say so
in the answer; the user approves it in the chat.
