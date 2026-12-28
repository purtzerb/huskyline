import './setup.mjs';
// Nothing moves a talk under somebody who has gone up in it: not typing, not the keyboard, not a growing field, a new message or a refresh.
// And a tap beside the field puts the keyboard away in each of them.
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {FAKE, FAKE_OWNER, IDEA} from './fixtures/pane-answers.mjs';
import {leadChat} from './helpers/lead-chat.mjs';
import {noTern, onlyToLookAt, openPane} from './helpers/pane.mjs';

const LONG = 'It is quiet there early in the morning. '.repeat(3);
const words = n => `Message ${n}. ${LONG}`;
const N = 40;
const at = Date.now() - 3_600_000;
const talkOf = n => Array.from({length: n}, (_, i) => ({id: String(i + 1).padStart(12, '0'), by: i % 2 ? 'lead' : 'owner', text: words(i + 1), at: at + i * 1000}));

/** Each place with a talk: how it is opened, and how a new message comes in. */
const PLACES = {
  'the Chat page': async (t, phone) => {
    let lead;
    const pane = await openPane(t, 'today', {
      phone, size: [1512, 900], config: {features: {chatWindow: true}, areas: []}, more: dir => ({HUSKYLINE_LEAD: join(dir, 'home/lead')}),
      prepare: async dir => {
        lead = await leadChat(join(dir, 'home'), join(dir, 'inbox'));
        for (let i = 1; i <= N; i++) (i % 2 ? lead.said : lead.answers)(words(i));
      },
    });
    await pane.until(async () => (await pane.tell('wait 300'), (await pane.tell(`tree [data-id$='${pane.chat}']`)).nodes.length), 'the tab is there', 30);
    await pane.tell('wait 500');
    await pane.tab('chat');
    return {pane, field: 'field-chat-say', send: 'write.row.send', more: n => lead.answers(words(n))};
  },
  'an idea': async (t, phone) => {
    const one = n => ({...IDEA, asked: undefined, seenAt: Date.now(), talk: talkOf(n).map(m => ({...m, id: `t-${m.id}`}))});
    const pane = await openPane(t, 'ideas', {phone, size: [1512, 900], seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER, ideaOne: one(N)}).forEach(([method, value]) => answerWith(JSON.stringify(value), method))});
    await pane.shows('A map of quiet walks');
    await pane.tell('wait 900');
    await pane.press('i-000001.all.text.head.title');
    return {pane, field: `field-idea-${IDEA.id}`, send: 'say.row.send', more: n => pane.answerWith(JSON.stringify(one(n)), 'ideaOne')};
  },
  ...Object.fromEntries([['a thing', 'request:r-000002'], ['a subject', 'subject:marketing'], ['a picture', 'show:show-00000001']].map(([name, id]) => [name, async (t, phone) => {
    const talk = n => body => JSON.stringify({...FAKE_OWNER['/owner/talk'], id, title: 'Quiet walks', line: '', stands: '', seenAt: Date.now(), talk: talkOf(n).slice(-(body?.most ?? N)), earlier: Math.max(0, n - (body?.most ?? N))});
    const pane = await openPane(t, id.startsWith('request') ? 'requests' : 'today', {
      phone, size: [1512, 900], config: {features: {chatWindow: true}, areas: []}, prepare: dir => writeFileSync(join(dir, 'p.md'), 'A page.'),
      seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER}).forEach(([method, value]) => answerWith(JSON.stringify(value), method)),
    });
    pane.answerWith(talk(N), '/owner/talk');
    if (name === 'a thing') {
      await pane.shows('3 in work');
      await pane.tell('wait 900');
      await pane.tab('done');
      await pane.shows('Larger pictures on the visit page');
      await pane.tell('wait 900');
      await pane.press('r-000002');
      await pane.tell('wait 900');
      await pane.press('talk');
    } else if (name === 'a subject') {
      pane.answerWith(JSON.stringify({subjects: [{id, name: 'Marketing', at, sleeps: false, now: [], holds: []}]}), '/owner/subjects');
      pane.answerWith(JSON.stringify({id, name: 'Marketing', sentence: 'The flyers are out, and 12 people came.', blocks: [{id: 'text-worked', kind: 'text', title: 'What worked', place: 'main', line: 'x', text: 'Flyers at the market.\n\n'.repeat(12)}]}), '/owner/subject');
      await pane.until(async () => (await pane.tell('wait 300'), (await pane.tell(`tree [data-id$='${pane.chat}']`)).nodes.length), 'the tab is there');
      await pane.tab('chat');
      await pane.sub('Subjects');
      await pane.shows('Marketing');
      await pane.tell('wait 900');
      await pane.press('s-subject-marketing');
    } else {
      pane.answerWith(JSON.stringify({shows: [{id: 'show-00000001', title: 'Quiet walks', at, project: 'Walnut', files: [{kind: 'film', file: '/nowhere/1.mp4', width: 780, height: 1688, seconds: 9}]}]}), '/owner/shows');
      await pane.tell('wait 900');
      await onlyToLookAt(pane);
      await pane.shows('Quiet walks');
      await pane.tell('wait 2000');
      await pane.press('look-show-00000001.all.in.text');
    }
    return {pane, field: `field-about-${id.replace(/[^\w-]/g, '-')}`, send: 'say.row.send', more: n => pane.answerWith(talk(n), '/owner/talk')};
  }])),
};

for (const [name, open] of Object.entries(PLACES)) for (const phone of [true, false]) test(`${name}, on the ${phone ? 'phone' : 'Mac'}: nothing moves it under them, and who is at the end stays there`, {skip: noTern}, async t => {
  const {pane, field, send, more} = await open(t, phone);
  const {tell, until} = pane;
  const rests = async () => {
    for (let i = 0; i < 2; i++) {
      await tell('wait 900');
      await new Promise(done => setTimeout(done, 400));
    }
  };
  /** Where message `n` is, or undefined while it is far away. */
  const y = async n => (await tell('tree .sf-md, .sf-text')).nodes.findLast(m => m.text?.startsWith(`Message ${n}.`))?.rect;
  /** Where what scrolls begins. Over a phone's keyboard Tern moves all of the pane up a little. */
  const box = async () => ((await tell("tree [data-role='huskyline.sheet.body']")).nodes[0] ?? (await tell("tree [data-role='huskyline.page']")).nodes.find(n => n.rect[3] > 100)).rect;
  const foot = async () => (await tell(`tree [data-id$='${field}']`)).nodes[0].rect[1];
  const atEnd = async n => {
    const [message, below] = [await y(n), await foot()];
    return message !== undefined && message[1] + message[3] <= below + 2 && message[1] + message[3] > below - 170;
  };
  const isAtEnd = (n, what) => until(async () => (await tell('wait 300'), atEnd(n)), what).catch(async error => {
    throw new Error(`${what}: ${JSON.stringify([await y(n), await foot()])}`);
  });
  const type = text => tell(`type ${JSON.stringify(text)}`);
  const grow = async () => {
    for (let i = 0; i < 4; i++) await tell('key Shift+Enter');
    await type('more');
  };
  const keyboard = async is => phone && (await tell(`size 390 ${is ? 510 : 844} 3`));
  const down = async () => {
    for (let i = 0, there = 0; i < 14 && there < 3; i++, there += Number(await atEnd(N))) {
      if (phone) for (const line of ['touch down 1 60 600', 'touch move 1 60 160 steps 4', 'touch up 1 60 160', 'wait 1500']) await tell(line);
      else for (const line of [`move ${(await box())[0] + 30} 600`, 'wheel 0 3000', 'wait 900']) await tell(line);
    }
  };
  const say = async () => {
    await pane.press(field);
    await rests();
  };
  if (name === 'a picture' || name === 'a subject') {
    // It opens at what there is to see, and the talk is below it.
    await rests();
    await down();
  }
  await isAtEnd(N, 'it opens at the newest');
  await rests();

  // Who is at the end stays there.
  await say();
  await keyboard(true);
  await isAtEnd(N, 'over the keyboard');
  await type('Hello');
  await grow();
  await isAtEnd(N, 'over the grown field');
  more(N + 1);
  await isAtEnd(N + 1, 'a new message comes into sight');
  await keyboard(false);
  await isAtEnd(N + 1, 'after the keyboard');

  // They go up to read.
  const [x, top] = await y(N + 1);
  if (phone) for (const line of [`touch down 1 200 220`, `touch move 1 200 700 steps 8`, `touch up 1 200 700`]) await tell(line);
  else {
    await tell(`move ${Math.round(x + 40)} ${Math.round(Math.max(150, top - 60))}`);
    await tell('wheel 0 -700');
  }
  await rests();
  await rests();
  let seen;
  for (let n = N + 1; n > 0 && !seen; n--) {
    const message = await y(n);
    if (message && message[1] > 150 && message[1] < 430) seen = [n, message[1] - (await box())[1]];
  }
  assert.ok(seen && seen[0] < N, `they have gone up: ${seen} ${JSON.stringify(await Promise.all([N + 1, N, N - 1, N - 2, N - 3, N - 4, N - 5, N - 6].map(y)))}`);
  const stays = async what => {
    await rests();
    const now = (await y(seen[0]))?.[1] - (await box())[1];
    assert.ok(Math.abs(now - seen[1]) <= 1, `${what}: message ${seen[0]} was at ${seen[1]} and is at ${now}`);
  };
  await stays('by itself');
  await say();
  await stays('a tap in the field');
  await keyboard(true);
  await stays('the keyboard opens');
  await type('a word');
  await stays('typing');
  await grow();
  await stays('the field grows');
  await tell('key Backspace');
  await stays('something is taken away again');
  more(N + 2);
  await tell('wait 12000');
  await stays('a new message');
  if (phone) {
    // A finger beside the field is all it takes, in every talk.
    const [left, above] = await box();
    const [from, to] = [above + 10, await foot() - 60];
    let aim;
    for (let n = N + 2; n > 0 && !aim; n--) {
      const at = await y(n);
      // A long one may begin above what is in sight.
      const high = at && Math.max(at[1] + 12, from);
      if (at && high < Math.min(at[1] + at[3], to)) aim = [at[0] + 30, high];
    }
    await tell(`touch tap 1 ${(aim ?? [left + 30, from]).map(Math.round).join(' ')}`);
    await until(async () => (await tell('tree .ph-typing')).nodes.length === 0, 'a tap on the talk puts the keyboard away');
  }
  await keyboard(false);
  await stays('the keyboard goes');
  await tell('wait 40000');
  await stays('a refresh');
  // Only their own words lead back to the newest.
  await say();
  await pane.press(send);
  await until(async () => (await tell('wait 300'), await y(N + 2) !== undefined), 'sending leads to the newest');
});
