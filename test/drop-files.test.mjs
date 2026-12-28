import './setup.mjs';
// Files dropped on the pane on the Mac, wherever they land on it, over a made-up lead chat.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {createIdeas} from '../src/ideas.mjs';
import {createSubjects} from '../src/subjects.mjs';
import {ROOT} from '../src/util.mjs';
import {leadChat} from './helpers/lead-chat.mjs';
import {noTern, openPane} from './helpers/pane.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
/** As macOS names it: with a narrow no-break space before AM. */
const SHOT = 'Screenshot 2027-01-05 at 8.49.12\u202fAM.png';

test('files dropped anywhere on the pane go along with the talk that is open, and the pane beside it keeps its own', {skip: noTern}, async t => {
  const pane = await openPane(t, 'today', {
    size: [1512, 900], config: {features: {chatWindow: true}, areas: []}, more: dir => ({HUSKYLINE_LEAD: join(dir, 'home/lead')}),
    prepare: async dir => {
      (await leadChat(join(dir, 'home'), join(dir, 'inbox'))).answers('Good morning.');
      await createSubjects({folder: dir}).write({name: 'The garden'});
      for (const name of [SHOT, 'bench.png']) writeFileSync(join(dir, name), PNG);
    },
  });
  const {tell, until, dir} = pane;
  const [shot, bench] = [SHOT, 'bench.png'].map(name => JSON.stringify(join(dir, name)));
  const read = name => JSON.parse(readFileSync(join(dir, name), 'utf8'));
  const chat = names => until(() => read('chat-window.json').draft.map(d => d.name).sort().join() === names.sort().join(), `beside the field: ${names}`);
  const blocks = async () => (await tell("tree [data-id$='tabs.chat']")).nodes[0].rect[0];
  await until(async () => (await tell("tree [data-id$='tabs.chat']")).nodes.length, 'the tabs are there');
  await tell('wait 1000');
  await pane.tab('chat');
  await pane.shows('Good morning.');
  // Huskyline stands at the right of a terminal.
  const wide = await blocks();
  await tell(`drop 1130 450 file ${shot}`);
  await chat([SHOT]);
  for (const [i, at] of ['1490 450', '800 450', '1130 120', '1130 760'].entries()) {
    await tell(`drop ${at} file ${shot} file ${bench}`);
    await chat([SHOT, ...Array(i + 1).fill([SHOT, 'bench.png']).flat()]);
    await until(async () => (await blocks()) === wide && !(await tell('state')).file_blocks?.length, 'nothing stays open beside it');
  }
  await pane.sub('Subjects');
  await pane.shows('The garden');
  await pane.press('s-subject-the-garden');
  await pane.shows('Say something about this');
  await tell('wait 900');
  await tell(`drop 1490 450 file ${shot}`);
  await until(() => Object.values(read('along.json').drafts).flat().map(d => d.name).join() === SHOT, 'it goes along with the open talk');
  await tell(`drop 740 450 file ${bench}`);
  await until(async () => (await tell('state')).file_blocks?.length === 1, 'what belongs to the terminal opens beside it');
  assert.equal(Object.values(read('along.json').drafts).flat().length, 1);
  // With nothing else in the tab no other block opens, not even for a moment.
  for (const at of ['550 450', '100 450']) for (const line of [`click ${at}`, 'key Meta+w', 'wait 500']) await tell(line);
  await tell(`drop 1490 450 file ${bench}`);
  await until(() => Object.values(read('along.json').drafts).flat().length === 2, 'alone in its tab it takes the file too');
  assert.equal((await tell('state')).file_blocks?.length ?? 0, 0);
});

test('a paste and a drop open nothing, however many answers are unread: the picture stands beside the field of what is open', {skip: noTern}, async t => {
  let idea;
  const pane = await openPane(t, 'today', {
    size: [1512, 900], config: {features: {chatWindow: true}, areas: [{name: 'Garden', folders: [], repos: []}]}, load: [join(ROOT, 'test/fixtures/clipboard.mjs')], more: dir => ({HUSKYLINE_LEAD: join(dir, 'home/lead')}),
    prepare: async dir => {
      (await leadChat(join(dir, 'home'), join(dir, 'inbox'))).answers('Good morning.');
      await createSubjects({folder: dir}).write({name: 'The garden'});
      const {methods} = createIdeas({folder: dir, projects: () => ['Garden'], leads: () => [], said: async () => null, levelOf: async () => 'ask', lead: {send: async () => null, check: async () => 'taken'}, requests: {make: async () => 'r-000001', stand: async () => [], stop: async () => []}, files: {root: dir, show: async () => null, list: async () => ({shows: []})}});
      ({id: idea} = await methods.idea({from: 'chat', title: 'A gnome that waves', projects: ['Garden'], brief: 'It waves at the gate.', step: 'One gnome.', pattern: 'with', position: {stand: 'for', sure: 'fairly', why: 'People show their gnomes.', against: 'They laugh once.', change: 'Nobody shares one.'}}, {id: 'main', name: 'Main', projects: null}));
      writeFileSync(join(dir, SHOT), PNG);
    },
  });
  const {tell, until, dir} = pane;
  const shot = JSON.stringify(join(dir, SHOT));
  const read = name => {
    try {
      return JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch {
      return {};
    }
  };
  const beside = {chat: () => read('chat-window.json').draft?.length ?? 0, any: () => Object.values(read('along.json').drafts ?? {}).flat().length};
  const titles = async () => (await tell("tree [data-id$='sheet.top.title'], .sf-overlay")).nodes.map(n => n.text?.slice(0, 40)).join('|');
  await until(async () => (await tell("tree [data-id$='tabs.chat']")).nodes.length, 'the tabs are there');
  await tell('wait 1000');
  const rest = ms => new Promise(done => setTimeout(done, ms));
  let turn = 0;
  /** An answer they have not read, about something else, which the pane has heard of. */
  const unread = async forYou => {
    pane.answerWith(JSON.stringify({talks: [{id: 'show:show-00000009', title: 'The review', unread: 1, waits: false, last: {by: 'lead', text: 'Two things are safe now.', at: Date.now() + ++turn, forYou}}]}), '/owner/talk-list');
    const asked = pane.asked('/owner/talk-list').length;
    await until(async () => (await rest(100), await tell('wait 2000'), pane.asked('/owner/talk-list').length >= asked + 2), 'the pane hears of it', 30);
  };
  const tries = async (where, count, field) => {
    for (const forYou of ['nothing', 'answer']) {
      for (const [how, ...lines] of [
        ['dropped in the middle', `drop 1130 450 file ${shot}`], ['dropped at the edge', `drop 1490 450 file ${shot}`],
        ['pasted as a file', `clipboard file ${shot}`, `click "[data-id$='${field}']"`, 'key Meta+v'], ['pasted as a picture', `clipboard flavor public.png ${shot}`, `click "[data-id$='${field}']"`, 'key Meta+v'],
      ]) {
        // They were in the terminal beside it.
        await tell('click 100 450');
        await unread(forYou);
        const [before, stood] = [count(), await titles()];
        for (const line of lines) await tell(line);
        await until(() => count() === before + 1, `${where}, ${how}: it stands beside the field`);
        await tell('wait 1200');
        assert.equal(await titles(), stood, `${where}, ${how}, an answer that says ${forYou}`);
      }
    }
  };
  await pane.tab('chat');
  await pane.shows('Good morning.');
  await tries('Chat', beside.chat, 'field-chat-say');
  await pane.sub('Subjects');
  await pane.shows('The garden');
  await pane.press('s-subject-the-garden');
  await pane.shows('Say something about this');
  await tell('wait 900');
  await tries('A subject', beside.any, 'field-about-subject-the-garden');
  await pane.press('sheet.top.close');
  await tell('wait 900');
  // A tap right after something moved is not taken.
  await until(async () => (await pane.tab('ideas'), await tell('wait 900'), (await pane.drawn()).includes('A gnome that waves')), 'the ideas stand there');
  await tell('wait 900');
  await pane.press(`${idea}.all.text.head.title`);
  await until(async () => (await tell(`tree [data-id$='field-idea-${idea}']`)).nodes.length, 'the idea is open');
  await tell('wait 900');
  await tries('An idea', beside.any, `field-idea-${idea}`);
});
