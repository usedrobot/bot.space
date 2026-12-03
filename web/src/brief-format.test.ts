import assert from 'node:assert/strict';
import { splitBriefs, headings, mediaLinks, firstImage } from './brief-format.ts';
const four = 'Here it is.\n\n````brief\nQ4 plan\nOne line summary.\n\n## Goals\nText\n```js\nx()\n```\n## Risks\nMore\n````\nDone.';
let s = splitBriefs(four);
assert.deepEqual(s.map(x=>x.kind), ['md','brief','md']);
assert.equal((s[1] as any).brief.title, 'Q4 plan');
assert.equal((s[1] as any).brief.summary, 'One line summary.');
assert.match((s[1] as any).brief.body, /```js\nx\(\)\n```\n## Risks/);
assert.deepEqual(headings((s[1] as any).brief.body), ['Goals','Risks']);
const three = '```brief\nT\nS\n\n## A\n```py\np\n```\n## B\n```\ntail';
s = splitBriefs(three);
assert.deepEqual(s.map(x=>x.kind), ['brief','md']);
assert.deepEqual(headings((s[0] as any).brief.body), ['A','B']);
s = splitBriefs('Working on it\n````brief\nT\nS\n\n## A');
assert.equal((s[1] as any).brief, null);
assert.deepEqual(splitBriefs('plain *md*').map(x=>x.kind), ['md']);

// MEDIA lines: images inline, workspace files via the Library, anything else via the media route; never a bare machine path
{
  const t = 'Done.\n\nMEDIA:/home/x/.hermes/profiles/store/workspace/monthly-reports/orders_oct2026.csv\nMEDIA:/tmp/secret/thing.pdf\nMEDIA:/home/x/proj/desktop-preview.png';
  const out = mediaLinks(t, 'store');
  assert.ok(out.includes('📎 [orders_oct2026.csv](/api/bots/store/files/bot/monthly-reports/orders_oct2026.csv)'));
  assert.ok(out.includes('📎 [thing.pdf](</api/bots/store/media?p=%2Ftmp%2Fsecret%2Fthing.pdf>)'));
  assert.ok(out.includes('![desktop-preview.png](</api/bots/store/media?p=%2Fhome%2Fx%2Fproj%2Fdesktop-preview.png>)'));
  assert.ok(!out.includes('MEDIA:'));
}

assert.equal(firstImage('text\n![chart](</api/bots/default/media?p=%2Fx.png>)\n![b](https://e.com/b.png)'), '/api/bots/default/media?p=%2Fx.png');
assert.equal(firstImage('![a](https://e.com/a.png)'), 'https://e.com/a.png');
assert.equal(firstImage('![a](http://e.com/a.png) ![b](javascript:x)'), null);
assert.equal(firstImage('no images'), null);
