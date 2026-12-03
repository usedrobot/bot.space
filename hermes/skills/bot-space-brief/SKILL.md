---
name: bot-space-brief
description: Use when the user asks for a brief, report, plan, write-up, decision memo, research summary or any long structured answer, or when a reply would run past a screen or two. In bot.space it shows as one card that opens as a clean reading page with contents and Download PDF.
---

# Briefs in bot.space

bot.space is a chat app for the Hermes bots on this machine. A fenced block tagged `brief` in your reply
shows as a single card. Tapping it opens the brief as its own page: title, one-line summary,
an "On this page" box built from your `##` headings, then the body. the user can download it as a PDF
or copy a link to it.

## Format

Open and close with FOUR backticks, so code blocks inside the brief survive:

`````text
````brief
The title on the first line (plain text, no #)
One sentence that says what the brief concludes or recommends.

## First section
Markdown body...

## Second section
...
````
`````

- Line 1: the title. Next line(s), up to the first blank line: the one-sentence summary.
- Then the body in Markdown. Use `##` for sections (they make the contents box) and `###` under them.
  Tables, lists, quotes and fenced code all render.
- One brief per reply. Outside the block, add one or two lines saying what it is and anything the user
  needs to decide. Don't repeat the brief's content in the chat.
- To revise, send a complete new brief block (it gets a new link) and say what changed.
- Every factual claim must come from something you checked; label anything you reasoned but did
  not verify. No HTML, scripts or images: they won't render.
- Short answers stay ordinary chat replies. Use a brief only when the length or structure earns it.
