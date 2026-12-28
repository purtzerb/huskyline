import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {createIdeas, sameIdea} from '../src/ideas.mjs';
import {createShows} from '../src/shows.mjs';
import {world} from './helpers/leads-world.mjs';

const HOLD = 1.1;
const STAND = {stand: 'against', sure: 'fairly', why: 'Few people walk at the same hour.', against: 'Ten people asked for it.', change: 'A week of walks at the same hour.'};
const OWN = {brief: 'Shows which paths are quiet now. People with shy dogs go there first.', position: STAND, pattern: 'with'};

/** Ideas beside the real requests, with a lead that takes every message at once, unless its chat is closed. */
const start = async (t, {levels = {}} = {}) => {
  const w = world(t);
  const folder = join(w.root, 'data');
  mkdirSync(folder, {recursive: true});
  const out = [];
  const fail = {};
  const files = createShows({folder: join(folder, 'ideas'), folders: () => [w.root], keep: Infinity, path: '/idea', now: w.now, tool: async (tool, args) => {
    if (tool === 'ffprobe') return JSON.stringify({streams: [{width: 800, height: 600}], format: {}});
    writeFileSync(args.at(-1), 'still');
    return '';
  }});
  const make = () => createIdeas({
    folder, now: w.now, projects: () => ['Cards', 'Pets', 'Huskyline'], leads: () => w.leads, said: w.work.said, levelOf: async p => levels[p] ?? 'ask', files,
    lead: {send: async (text, {lead}) => (w.closed ? null : (out.push([lead.id, text]), {chat: lead.id, file: String(out.length)})), check: async () => (w.read === false ? 'waiting' : 'taken')},
    requests: {make: async r => (fail.now ? Promise.reject(new Error('Not now')) : w.work.requestAdd(r)), stand: w.work.ideaRequests, stop: w.work.requestStop},
  });
  const i = make();
  const later = async minutes => {
    w.minute += minutes;
    await i.tick();
    await i.tick();
  };
  const as = (name, lead = w.main, chat = w.mainChat) => given => i.methods[name]({from: chat.id, ...given}, lead);
  return {...w, w, i, out, fail, make, later, folder, idea: as('idea'), say: as('ideaSay'), move: as('ideaMove'), learned: as('ideasLearned'), fill: as('ideasFill'), as, cards: async asker => (await i.view(asker)).ideas, wishes: async () => (await w.work.requests()).open};
};
const FENCED = '```mermaid\nflowchart TD\n  A[Walk] --> B[Map]\n```';

test('the same idea is found and joined, never a second card, and can be taken apart again', async t => {
  assert.ok(sameIdea('Map of quiet walks', 'A map with the quiet walks'));
  assert.ok(!sameIdea('Map of quiet walks', 'Map of vets'));
  assert.ok(!sameIdea('Dark mode', 'Dark chocolate for dogs'));
  const s = await start(t);
  const {id} = await s.i.taps.add({text: 'A map of quiet walks. For shy dogs', projects: ['Pets']});
  await s.i.taps.add({text: 'A map of quiet walks. For shy dogs', projects: ['Pets']});
  assert.equal((await s.i.one({id})).words.length, 1, 'the same tap, sent twice, is one');
  s.w.minute += 5;
  assert.equal((await s.i.taps.add({text: 'quiet walks map'})).id, id);
  const joined = await s.idea({title: 'Map of quiet walks', projects: ['Cards'], brief: 'Paths that are quiet now.'});
  assert.deepEqual([joined.id, joined.joined, (await s.cards()).length], [id, true, 1]);
  const one = await s.i.one({id});
  assert.deepEqual([one.projects, one.brief, one.words.length], [['Pets', 'Cards'], 'Paths that are quiet now.', 2]);
  const {apart} = await s.move({id, split: one.talk.find(t => t.joined).id});
  assert.deepEqual((await s.cards()).map(c => c.title).sort(), ['A map of quiet walks.', 'quiet walks map']);
  assert.deepEqual((await s.i.one({id: apart.id})).words.map(w => w.text), ['quiet walks map']);
});

test('what they write reaches the lead once, in one message with the talk so far, also when its chat was closed', async t => {
  const s = await start(t);
  const {id} = await s.i.taps.add({text: 'A map of quiet walks', projects: ['Pets']});
  await s.say({id, text: 'There is a map already.', position: STAND, sections: {exists: 'The map shows parks.'}});
  s.w.closed = true;
  await s.i.taps.say({id, text: 'Also at night?'});
  await s.i.taps.say({id, text: 'Also at night?'});
  await s.i.taps.say({id, text: 'This part is not true', about: {section: 'exists'}});
  await s.later(HOLD);
  assert.equal(s.out.length, 0);
  s.w.closed = false;
  await s.later(HOLD);
  await s.later(HOLD);
  assert.equal(s.out.length, 1);
  const [[to, text]] = s.out;
  assert.equal(to, 'main');
  assert.equal(text.match(/Also at night\?/g).length, 1);
  for (const part of [id, 'about What is there already: “This part is not true”', 'You: There is a map already.', 'permit building and trying only', `ideas/${id}.md`]) assert.ok(text.includes(part), part);
  assert.match(readFileSync(join(s.folder, `ideas/${id}.md`), 'utf8'), /The map shows parks\.[\s\S]*Where the lead stands[\s\S]*Also at night\?/);
  // Nobody answered, so it is brought up once more, and only once.
  await s.later(40);
  await s.later(40);
  await s.later(400);
  assert.equal(s.out.length, 2);
  assert.match(s.out[1][1], /no answer for/);
  await s.say({id, text: 'Yes, with lights.'});
  assert.equal((await s.i.waiting()).length, 0);
});

test('an answer shows as new until they have opened it, with what changed in the document, and older versions open', async t => {
  const s = await start(t);
  const {id} = await s.i.taps.add({text: 'A map of quiet walks', projects: ['Pets']});
  assert.deepEqual((await s.cards()).map(c => [c.forYou, c.label, c.unread]), [[false, 'New', 0]], 'it is the lead\'s turn');
  s.w.minute += 1;
  await assert.rejects(s.say({id, text: 'Nice idea!'}), /says where you stand/, 'the first answer says what the lead thinks');
  await s.say({id, text: 'There is a map already.', position: STAND, brief: 'Quiet paths on the map.', sections: {how: FENCED}, changed: 'It has a drawing now.'});
  const [card] = await s.cards();
  assert.deepEqual([card.forYou, card.unread, card.drawn, card.stage, card.stand], [true, 1, FENCED, 'talking', 'Against']);
  assert.equal((await s.say({id, text: 'And one more thing.'})).next.includes('document'), true);
  const {was} = await s.i.taps.seen({id});
  assert.deepEqual((await s.i.one({id})).changes.filter(c => c.at > was && c.by === 'lead').map(c => c.what), ['It has a drawing now.']);
  assert.equal((await s.cards())[0].unread, 0);
  s.w.minute += 1;
  await s.idea({id, brief: 'Quiet paths, also at night.'});
  const {versions} = await s.i.one({id});
  assert.deepEqual([(await s.i.one({id, version: versions.at(-1).n})).brief, (await s.i.one({id})).brief], ['Quiet paths on the map.', 'Quiet paths, also at night.']);
});

test('a yes makes exactly one request in each project, each lead hears of its own with its rule, and the stage follows', async t => {
  const s = await start(t, {levels: {Pets: 'trust', Cards: 'ask'}});
  const {id} = await s.idea({title: 'Map of quiet walks', projects: ['Pets', 'Cards'], ...OWN, step: 'One park, drawn by hand.'});
  await s.i.taps.yes({id});
  assert.equal((await s.wishes()).length, 0, 'it can still be taken back');
  await assert.rejects(s.i.taps.yes({id}), /already/);
  await s.later(HOLD);
  await s.make().tick();
  await s.later(HOLD);
  const wishes = await s.wishes();
  assert.deepEqual(wishes.map(r => [r.title, r.project, r.idea]).sort((a, b) => a[1].localeCompare(b[1])), [['Map of quiet walks', 'Cards', id], ['Map of quiet walks', 'Pets', id]]);
  assert.equal(s.out.length, 2);
  const [cards, main] = ['cards', 'main'].map(lead => s.out.find(([to]) => to === lead)[1]);
  assert.match(cards, /\(Cards\)\. Cards: build and test it\. Before anything goes live there, ask for their yes/);
  assert.ok(!cards.includes('(Pets).'));
  assert.match(main, /Pets: it may go live as this project's level allows/);
  assert.equal(s.w.told.length, 0, 'the requests say nothing of their own');
  const pets = wishes.find(r => r.project === 'Pets').id;
  assert.match(await s.i.hindered([`Build the map (${pets})`]), /needs all of it/);
  assert.equal(await s.i.hindered([`Read /x/${id}.md first (${pets})`]), null);
  assert.equal((await s.cards())[0].stage, 'yes');
  s.w.mainChat.orders('Walks', `Read ${id}.md. Build the map (${pets})`);
  await s.w.work.look();
  await s.later(1);
  const [card] = await s.cards();
  assert.deepEqual([card.stage, card.requests.map(r => r.project).sort()], ['trying', ['Cards', 'Pets']]);
  for (const r of wishes) await s.w.work.requestSet({id: r.id, untie: (await s.w.work.items()).map(i => i.id), result: {text: 'People found 12 quiet paths'}});
  await s.later(1);
  assert.deepEqual([(await s.cards())[0].stage, (await s.cards())[0].label], ['live', 'Done']);
  // Two weeks later the numbers are asked for, once, and praise without a number is none.
  s.out.length = 0;
  await s.later(15 * 1440);
  await s.later(1440);
  assert.equal(s.out.filter(([, m]) => m.includes('Did it do what it promised')).length, 1);
  await assert.rejects(s.idea({id, outcome: {text: 'It went well', kept: 'yes'}}), /in numbers/);
  await s.idea({id, outcome: {text: '40 of 200 people used it', kept: 'partly'}});
  assert.equal((await s.i.one({id})).outcome.says, 'It did part of it');
});

test('an answer that comes while they leave an idea stays new, what was drawn does not', async t => {
  const s = await start(t);
  const {id} = await s.i.taps.add({text: 'A bench under the oak'});
  const last = async () => (await s.i.one({id})).talk.at(-1)?.id ?? '';
  const before = await last();
  s.w.minute += 1;
  await s.say({id, text: 'There is some wood behind the barn.', position: STAND});
  s.w.minute += 1;
  await s.i.taps.seen({id, last: before});
  assert.equal((await s.cards())[0].unread, 1);
  await s.i.taps.seen({id, last: await last()});
  assert.equal((await s.cards())[0].unread, 0);
});

test('undo takes a choice back before anybody heard of it; later comes back by itself, and nothing is ever gone', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Map of quiet walks', projects: ['Pets'], ...OWN});
  await s.i.taps.yes({id});
  await s.i.taps.undo({id});
  await s.later(1);
  assert.deepEqual([(await s.wishes()).length, s.out.length, (await s.cards())[0].stage, (await s.i.one({id})).choices], [0, 0, 'new', []]);
  await s.i.taps.no({id});
  await s.i.taps.reason({id, text: 'Too much work'});
  await s.later(1);
  assert.match(s.out[0][1], /No thanks: “Too much work”\. That holds/);
  await assert.rejects(s.i.taps.undo({id}), /too late/);
  await s.i.taps.back({id});
  await s.i.taps.later({id, until: new Date(s.w.now() + 3 * 86_400_000).toISOString()});
  assert.deepEqual((await s.cards()).map(c => [c.stage, c.forYou]), [['later', false]]);
  await s.later(4 * 1440);
  assert.deepEqual((await s.cards()).map(c => [c.stage, c.forYou]), [['talking', true]]);
});

test('a no is answered once by the lead and never turned back by it', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Map of quiet walks', projects: ['Pets'], ...OWN, position: {...STAND, stand: 'for'}});
  await s.i.taps.no({id, text: 'nobody needs that'});
  await s.later(1);
  await s.say({id, text: 'I see it otherwise: ten people asked.'});
  await assert.rejects(s.say({id, text: 'Really.'}), /answered that once/);
  await assert.rejects(s.move({id, stage: 'talking'}), /Only their own words/);
  await assert.rejects(s.idea({title: 'Map of the quiet walks', projects: ['Pets'], ...OWN}), /said no to this.*nobody needs that/s);
  assert.equal((await s.cards())[0].stage, 'no');
  assert.match(await s.i.hindered([`Try a small one (${id})`]), /said no/);
  // Two views stand side by side, and the overruled one is looked at again on its day.
  const one = await s.i.one({id});
  assert.deepEqual([one.apart, one.position.stand, one.his.stand, one.objections.length], [true, 'for', 'against', 1]);
  s.out.length = 0;
  await s.later(61 * 1440);
  assert.match(s.out[0][1], /Look at how it turned out/);
  await s.idea({id, turnedOut: 'Nobody asked again in two months. They were right.'});
  await s.later(1440);
  assert.equal(s.out.length, 1);
  s.w.mainChat.kim('ok bring the quiet walks back');
  assert.equal((await s.move({id, stage: 'talking', words: 'bring the quiet walks back'})).stage, 'Being talked about');
});

test('the lead brings few ideas of its own, has read what was decided, and says where it stands', async t => {
  const s = await start(t);
  await s.learned({text: '- Small things that help at once\n- Nothing with ads'});
  await assert.rejects(s.idea({title: 'Dog radio', projects: ['Pets'], brief: 'Music.', position: STAND}), /Nothing with ads/);
  await assert.rejects(s.idea({title: 'Dog radio', projects: ['Pets'], brief: 'Music.', pattern: 'with'}), /says where you stand/);
  await s.idea({title: 'Dog radio', projects: ['Pets'], ...OWN, pattern: 'against'});
  await assert.rejects(s.idea({title: 'Cat cinema', projects: ['Pets'], ...OWN, pattern: 'against'}), /One of every three/);
  await s.idea({title: 'Cat cinema', projects: ['Pets'], ...OWN});
  await s.idea({title: 'Bird library', projects: ['Pets'], ...OWN});
  assert.equal((await s.cards()).find(c => c.title === 'Dog radio').against, true);
  // What they said themselves is never limited, and has to be what they typed.
  s.w.mainChat.kim('what if fish had a theatre');
  await assert.rejects(s.idea({title: 'Fish theatre', words: 'I want a theatre'}), /as it was written/);
  assert.equal((await s.cards()).length, 3);
  await s.idea({title: 'Fish theatre', words: 'what if fish had a theatre', projects: ['Pets']});
  for (const title of ['Snail race', 'Hamster hotel']) await s.idea({title, projects: ['Pets'], ...OWN});
  await assert.rejects(s.idea({title: 'Parrot school', projects: ['Pets'], ...OWN}), /5 ideas of yours wait/);
  await s.i.taps.no({id: (await s.cards()).find(c => c.title === 'Snail race').id});
  await s.idea({title: 'Parrot school', projects: ['Pets'], ...OWN});
  await s.i.taps.correct({text: 'I like ads when they are funny'});
  await s.later(HOLD);
  assert.ok(s.out.some(([, m]) => m.includes('I like ads when they are funny')));
});

test('only their own words decide for them in the chat, and what was decided on the way is kept with those words', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Map of quiet walks', projects: ['Pets'], ...OWN});
  await assert.rejects(s.move({id, stage: 'yes'}), /theirs? to say|'s to say/);
  await assert.rejects(s.move({id, stage: 'live'}), /has not said go/);
  s.w.mainChat.kim('yes do the quiet walks, but only parks');
  await assert.rejects(s.idea({id, decided: [{text: 'Only parks', words: 'only streets'}]}), /as it was written/);
  await s.idea({id, decided: [{text: 'Only parks', words: 'only parks'}]});
  const moved = await s.move({id, stage: 'yes', words: 'yes do the quiet walks, but only parks'});
  assert.deepEqual([moved.requests.length, (await s.move({id, stage: 'yes'})).requests[0].id === moved.requests[0].id, (await s.wishes()).length], [1, true, 1]);
  assert.match(moved.may, /money, a message to a person, production data and deleting something still need/);
  assert.deepEqual((await s.i.one({id})).decided.map(d => [d.text, d.words]), [['Only parks.', 'only parks']]);
  await s.later(1);
  assert.equal(s.out.length, 0, 'the lead did it itself and is not told');
});

test('undo takes only its own tap away, and an entry with nothing to say holds nobody up', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Map of quiet walks', projects: ['Pets'], ...OWN});
  await s.i.taps.yes({id});
  await s.i.taps.say({id, text: 'Only parks please'});
  await s.i.taps.undo({id});
  await s.later(1);
  const one = await s.i.one({id});
  assert.deepEqual([one.talk.map(t => t.text), one.stage, one.waits, (await s.wishes()).length], [['Only parks please'], 'talking', true, 0]);
  assert.ok(s.out[0][1].includes('Only parks please'));
  await s.say({id, text: 'Yes.'});
  await s.i.taps.more({id});
  await s.i.taps.say({id, text: 'And the river?'});
  await s.i.taps.undo({id});
  assert.equal((await s.i.waiting()).length, 1, 'what they wrote after the tap still wants an answer');
  await s.later(1);
  s.out.length = 1;
  // The reminder is still waiting to be told when the answer comes.
  s.w.closed = true;
  await s.later(40);
  await s.say({id, text: 'Parks it is.'});
  s.w.closed = false;
  await s.i.taps.say({id, text: 'Thank you'});
  await s.later(1);
  assert.deepEqual([s.out.length, s.out[1][1].includes('Thank you'), s.out[1][1].includes('no answer for')], [2, true, false]);
});

test('a yes that turns into a no in time makes nothing, one that fails is made later, and none grows to other projects', async t => {
  const s = await start(t);
  const a = (await s.idea({title: 'Map of quiet walks', projects: ['Pets'], ...OWN})).id;
  await s.i.taps.yes({id: a});
  await assert.rejects(s.move({id: a, stage: 'no'}), /to say/, 'the lead alone does not take their yes away');
  s.w.mainChat.kim('no wait, forget the quiet walks');
  await s.move({id: a, stage: 'no', words: 'forget the quiet walks'});
  await s.later(1);
  assert.equal((await s.wishes()).length, 0);
  const b = (await s.idea({title: 'Dog radio', projects: ['Pets', 'Cards'], ...OWN})).id;
  s.w.mainChat.kim('yes to the dog radio');
  s.fail.now = true;
  assert.match((await s.move({id: b, stage: 'yes', words: 'yes to the dog radio'})).next, /tried again by itself/);
  await s.i.taps.say({id: b, text: 'With cat songs'});
  await s.later(1);
  assert.ok(s.out.some(([, m]) => m.includes('With cat songs')), 'what else waits is told all the same');
  s.fail.now = false;
  await s.later(1);
  const wishes = await s.wishes();
  assert.deepEqual(wishes.map(r => r.project).sort(), ['Cards', 'Pets']);
  assert.ok(s.out.some(([to, m]) => to === 'cards' && m.includes('Before anything goes live there')), 'the other lead hears of its own');
  await assert.rejects(s.move({id: b, stage: 'yes', projects: ['Pets', 'Cards', 'Huskyline']}), /For more give their "words"/);
  // Moved to another project it is the same request still.
  await s.w.work.requestTaps.project({id: wishes.find(r => r.project === 'Pets').id, project: 'Huskyline'});
  await s.move({id: b, stage: 'yes'});
  await s.later(1);
  assert.equal((await s.wishes()).length, 2);
  // For everybody: one request, until the lead says where it begins.
  const {id: c} = await s.i.taps.add({text: 'Ask less', projects: ['All']});
  await s.i.taps.yes({id: c});
  await s.later(1);
  assert.deepEqual((await s.wishes()).filter(r => r.idea === c).map(r => r.project), ['Misc']);
  await s.move({id: c, stage: 'yes', projects: ['Pets', 'Cards']});
  assert.deepEqual((await s.wishes()).filter(r => r.idea === c).map(r => r.project).sort(), ['Cards', 'Misc', 'Pets']);
});

test('their yes in the chat is the last word: no older tap undoes it, contradicts it, or lets it grow while it waits', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Map of quiet walks', projects: ['Pets'], ...OWN});
  await s.i.taps.no({id});
  s.w.mainChat.kim('yes do the quiet walks');
  await s.move({id, stage: 'yes', words: 'yes do the quiet walks'});
  await assert.rejects(s.i.taps.undo({id}), /too late/);
  await s.later(1);
  assert.deepEqual([s.out.length, (await s.cards())[0].stage], [0, 'yes'], 'and the lead does not read of a no');
  const b = (await s.idea({title: 'Dog radio', projects: ['Pets'], ...OWN})).id;
  const c = (await s.idea({title: 'Cat cinema', projects: ['Cards'], ...OWN})).id;
  await s.i.taps.yes({id: b});
  await assert.rejects(s.idea({id: b, projects: ['Cards', 'Huskyline']}), /said go to it as it is/);
  await s.idea({id: b, joins: c});
  await s.later(1);
  assert.deepEqual((await s.wishes()).filter(r => r.idea === b).map(r => r.project), ['Pets']);
  // A request that could be made only later is told to the lead that had passed the yes on.
  s.out.length = 0;
  const d = (await s.i.taps.add({text: 'Bird library', projects: ['Pets', 'Cards']})).id;
  await s.later(1);
  s.out.length = 0;
  s.w.mainChat.kim('yes to the birds');
  s.fail.now = true;
  await s.move({id: d, stage: 'yes', words: 'yes to the birds'});
  s.fail.now = false;
  await s.later(1);
  assert.deepEqual(s.out.map(([to]) => to).sort(), ['cards', 'main']);
  s.out.length = 0;
  s.w.mainChat.kim('and for Huskyline too');
  await s.move({id: d, stage: 'yes', projects: ['Pets', 'Cards', 'Huskyline'], words: 'and for Huskyline too'});
  await s.later(1);
  assert.deepEqual([s.out.length, (await s.wishes()).filter(r => r.idea === d).length], [0, 3], 'nobody hears twice of the same request');
});

test('what they put off or turned down only they bring back, and a new question of theirs on it may be answered', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Map of quiet walks', projects: ['Pets'], ...OWN});
  await s.i.taps.later({id});
  await assert.rejects(s.move({id, stage: 'new'}), /to say/);
  await s.i.taps.back({id});
  await s.i.taps.no({id});
  await s.say({id, text: 'Ten people asked.'});
  await assert.rejects(s.move({id, stage: 'no'}), /already|to say/);
  await s.i.taps.say({id, text: 'Which ten?'});
  await s.say({id, text: 'Those from the park.'});
  await assert.rejects(s.say({id, text: 'And more.'}), /answered that once/);
});

test('joined ideas stay to be found: no circles, no lost question', async t => {
  const s = await start(t);
  const ids = [];
  for (const title of ['Dog radio', 'Cat cinema', 'Bird library']) ids.push((await s.idea({title, projects: ['Pets'], ...OWN})).id);
  await s.i.taps.say({id: ids[1], text: 'With popcorn?'});
  await s.idea({id: ids[0], joins: ids[1]});
  await assert.rejects(s.idea({id: ids[1], joins: ids[2]}), /goes on in/);
  await assert.rejects(s.idea({id: ids[2], joins: ids[1]}), /goes on in/);
  assert.deepEqual((await s.i.waiting()).map(i => i.id), [ids[1]]);
  assert.equal((await s.i.taps.add({text: 'a cat cinema'})).id, ids[0], 'said again it goes to where it went on');
});

test('what they wrote on the page counts as their words for a decision and a view, and what they never wrote does not', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Shared sheds', projects: ['Pets'], ...OWN});
  s.w.mainChat.kim('something else entirely');
  await s.i.taps.say({id, text: "Good.\nWe can't share half a shed, so all or nothing"});
  await s.i.taps.more({id});
  await s.say({id, text: 'Then all of it.', decided: [{text: 'Sheds are built whole', words: 'We can’t share half a shed'}], his: {stand: 'for', words: 'all or nothing'}});
  const one = await s.i.one({id});
  assert.deepEqual([one.decided.map(d => d.words), one.his.words, one.decided[0].at], [['We can’t share half a shed'], 'all or nothing', one.talk[0].at]);
  await assert.rejects(s.idea({id, decided: [{text: 'x', words: 'half is fine'}]}), /as it was written/);
  await assert.rejects(s.idea({id, decided: [{text: 'x', words: 'Tell me more'}]}), /as it was written/, 'a tap is no sentence of theirs');
  await assert.rejects(s.idea({id, decided: [{text: 'x', words: 'Then all of it'}]}), /as it was written/, 'nor is what the lead said');
});

test('what stood in the field goes along with a yes, a no or a later, all of it, and Undo takes it back', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Shared sheds', projects: ['Pets'], step: 'A shed for two', decided: [], ...OWN});
  const long = `Whole or not at all. ${'With locks. '.repeat(40)}And at night.`;
  const first = await s.i.taps.yes({id, text: long});
  assert.match(first.covers, /The first step: A shed for two\. To build and try/);
  await s.i.taps.undo({id});
  let one = await s.i.one({id});
  assert.deepEqual([one.talk.length, one.covers, one.stage], [0, undefined, 'new']);
  await s.i.taps.later({id, text: 'After the winter'});
  await s.i.taps.undo({id});
  await s.i.taps.yes({id, text: long});
  // What the lead writes in later is not what they agreed to.
  await s.idea({id, step: 'Something far bigger'});
  await s.later(HOLD);
  one = await s.i.one({id});
  assert.deepEqual([one.undo, one.covers.includes('A shed for two')], [0, true]);
  const text = s.out.at(-1)[1];
  assert.ok(text.includes('And at night.') && text.includes('The first step: A shed for two') && !text.includes('far bigger'), text);
  assert.match((await s.wishes())[0].words?.[0]?.text ?? JSON.stringify(await s.wishes()), /Whole or not at all/);
  const other = await s.i.taps.add({text: 'Weekly numbers by mail', projects: ['Pets']});
  await s.i.taps.no({id: other.id, text: 'Nobody reads mail'});
  await s.later(HOLD);
  assert.ok(s.out.at(-1)[1].includes('Nobody reads mail'));
  assert.equal((await s.i.one({id: other.id})).talk.at(-1).text, 'Nobody reads mail');
});

test('“Is this your Go?”: the lead may ask once about a comment, only a tap answers, and what they write since ends the question', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Shared sheds', projects: ['Pets'], ...OWN});
  await assert.rejects(s.say({id, askGo: true}), /only after a comment/);
  await s.i.taps.say({id, text: 'That should be enough to begin with'});
  await s.say({id, askGo: true});
  await assert.rejects(s.say({id, askGo: true}), /asked that/);
  const {asked} = await s.i.one({id});
  assert.deepEqual([(await s.i.one({id})).stage, (await s.wishes()).length], ['talking', 0], 'the question alone decides nothing');
  await s.i.taps.say({id, text: 'Wait, one more thing'});
  assert.equal((await s.i.one({id})).asked, undefined);
  await assert.rejects(s.i.taps.yes({id, asked}), /question is over/);
  await s.say({id, text: 'That is in now. Is this your Go?', askGo: true});
  await s.i.taps.yes({id, asked: (await s.i.one({id})).asked});
  await s.later(HOLD);
  assert.equal((await s.wishes()).length, 1);
  assert.ok(s.out.at(-1)[1].includes('“Wait, one more thing”'));
});

test('an idea that comes from their words on another one counts them, with the day they wrote them', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Shared sheds', projects: ['Pets'], ...OWN});
  await s.i.taps.say({id, text: "And there's no page for the tools yet"});
  const made = await s.idea({title: 'Tool list', words: 'there’s no page for the tools', projects: ['Pets'], ...OWN});
  assert.match(made.next, /Shared sheds/);
  const [word] = (await s.i.one({id: made.id})).words;
  assert.deepEqual([word.text, word.at], ['there’s no page for the tools', (await s.i.one({id})).talk[0].at]);
  s.w.mainChat.kim('something else entirely');
  await assert.rejects(s.idea({title: 'Cat page', words: 'we need a page for cats', projects: ['Pets'], ...OWN}), /as it was written/);
  await assert.rejects(s.idea({title: 'Cat page', words: 'no page', projects: ['Pets'], ...OWN}), /as it was written/, 'two short words stand anywhere by chance');
});

test('a card says whose turn it is, and a heart tells the lead once without asking for anything', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Shared sheds', projects: ['Pets'], ...OWN});
  const card = async () => (await s.cards()).find(c => c.id === id);
  assert.deepEqual([(await card()).turn, (await card()).answered], [undefined, false]);
  await s.i.taps.love({id, on: true});
  await s.i.taps.love({id, on: false});
  await s.later(HOLD);
  assert.equal(s.out.length, 0, 'a slip is not told');
  await s.i.taps.love({id, on: true});
  await s.i.taps.love({id, on: true});
  await s.later(HOLD);
  assert.equal(s.out.length, 1);
  assert.match(s.out[0][1], /They like it: a heart, and no yes/);
  assert.doesNotMatch(s.out[0][1], /Answer there within minutes/);
  assert.deepEqual([(await card()).loved, (await s.wishes()).length], [true, 0]);
  await s.i.taps.say({id, text: 'Also at night?'});
  assert.equal((await card()).turn, 'Your question is being looked into');
  await s.say({id, text: 'Yes.'});
  assert.deepEqual([(await card()).turn, (await card()).answered], ['The lead answered you', true]);
  await s.i.taps.say({id, text: 'Then do it at night'});
  assert.deepEqual([(await card()).turn, (await card()).yours], ['Your thought is being looked into', false], 'their word is the newer one, read or not');
  await s.i.taps.yes({id});
  await s.later(HOLD);
  await s.i.taps.seen({id});
  await assert.rejects(s.say({id, text: 'It begins.'}), /what they see first/);
  await s.say({id, text: 'It begins.', first: 'twelve pictures', when: 'tonight'});
  await s.i.taps.seen({id});
  assert.match((await card()).turn, /^Going since \d+:\d\d .M\. First: twelve pictures, tonight\.$/);
});

test('after a Go the lead is asked once what comes first; Stop ends its request, and a new Go takes it up again', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Shared sheds', projects: ['Pets'], ...OWN});
  await assert.rejects(s.say({id, text: 'x', first: 'a', when: 'b'}), /after a Go/);
  await s.i.taps.yes({id});
  await s.later(HOLD);
  const [{id: request}] = (await s.i.one({id})).requests;
  const told = s.out.length;
  await s.later(11);
  await s.later(11);
  assert.equal(s.out.length, told + 1, 'asked once');
  assert.match(s.out.at(-1)[1], /"first":"…","when":"…"/);
  assert.equal((await s.i.one({id})).going.late, true);
  await s.say({id, first: 'twelve pictures', when: 'tonight'});
  await s.i.taps.stop({id});
  await s.later(HOLD);
  assert.match(s.out.at(-1)[1], new RegExp(`They stopped it[^]*${request}`));
  let one = await s.i.one({id});
  assert.deepEqual([one.stage, one.going, one.requests, (await s.wishes()).length], ['talking', undefined, [], 0]);
  await s.i.taps.yes({id, text: 'Smaller this time'});
  await s.later(HOLD);
  one = await s.i.one({id});
  assert.deepEqual([one.requests.map(r => r.id), (await s.wishes()).length], [[request], 1]);
  assert.equal(one.going.first, undefined, 'what was promised before holds no more');
});

test('something said gives another idea: it takes along what was chosen, grew out of the old one, and that one stays as it is', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'A gnome that waves', projects: ['Pets'], ...OWN});
  await s.i.taps.say({id, text: 'Not for me'});
  await s.say({id, text: 'Then only the pattern?'});
  await s.i.taps.say({id, text: 'Patterns people can cut out at home'});
  const before = await s.i.one({id});
  const [first, , last] = before.talk;
  const made = await s.i.taps.spark({id, text: 'Cut out a gnome of your own', talk: [last.id]});
  assert.equal((await s.i.taps.spark({id, text: 'Cut out a gnome of your own', talk: [last.id]})).id, made.id, 'the same tap twice is one');
  const one = await s.i.one({id: made.id});
  assert.deepEqual([one.projects, one.links.map(l => [l.id, l.says]), one.requests], [['Pets'], [[id, 'Grew out of']], []]);
  const after = await s.i.one({id});
  assert.deepEqual([after.stage, after.talk], [before.stage, before.talk]);
  await s.later(HOLD);
  const text = s.out.at(-1)[1];
  assert.match(text, /grew out of “A gnome that waves”[^]*Patterns people can cut out at home/);
  const document = readFileSync(one.document, 'utf8');
  assert.ok(document.includes('## Where it comes from') && document.includes('Patterns people') && !document.includes(first.text));
  // The lead may offer it, once for each comment; their one tap does it.
  await s.say({id, spark: 'Patterns to cut'});
  await assert.rejects(s.say({id, spark: 'Patterns'}), /offered that/);
  const offered = (await s.i.one({id})).talk.at(-1);
  const split = await s.i.taps.spark({id, offered: offered.id});
  assert.equal((await s.i.taps.spark({id, offered: offered.id})).id, split.id);
  assert.deepEqual([split.title, (await s.i.one({id: split.id})).words.map(w => w.text)], ['Patterns to cut', ['Patterns people can cut out at home']]);
  await assert.rejects(s.say({id: made.id, spark: 'x'}), /only for something they said/);
});

test('linked ideas: what moves in one has to be looked at in the other, and its meaning is written there', async t => {
  const s = await start(t);
  const a = (await s.idea({title: 'Map of quiet walks', projects: ['Pets'], ...OWN})).id;
  const b = (await s.idea({title: 'Dog radio', projects: ['Pets'], ...OWN, links: [{to: a, kind: 'strengthens', why: 'Music for the walk'}]})).id;
  assert.deepEqual((await s.i.one({id: a})).links.map(l => [l.id, l.says]), [[b, 'Stronger with']]);
  await assert.rejects(s.idea({id: a, links: [{to: a, kind: 'grew'}]}), /to another idea/);
  s.w.minute += 1;
  const moved = await s.idea({id: a, brief: 'Only parks now.'});
  assert.deepEqual(moved.linked.map(l => l.id), [b]);
  assert.deepEqual((await s.i.view(s.w.main)).lookAt.map(l => l.id), [b]);
  await s.idea({id: b, means: {[a]: 'The music needs no street map'}});
  assert.deepEqual([(await s.i.view(s.w.main)).lookAt, (await s.i.one({id: b})).changes.at(-1).what], [[], '“Map of quiet walks” moved: The music needs no street map.']);
  await s.i.taps.no({id: a});
  await s.later(1);
  assert.ok(s.out[0][1].includes(`“Dog radio” (${b})`));
});

test('a lead for some projects sees and answers only theirs', async t => {
  const s = await start(t);
  const pets = (await s.idea({title: 'Map of quiet walks', projects: ['Pets'], ...OWN})).id;
  const {id} = await s.i.taps.add({text: 'Gold edges', projects: ['Cards']});
  await s.i.taps.add({text: 'Ask less for everybody', projects: ['All']});
  await s.later(HOLD);
  assert.deepEqual(s.out.map(([to]) => to).sort(), ['cards', 'main']);
  const own = name => s.as(name, s.w.cards, s.w.cardsChat);
  assert.deepEqual((await s.cards(s.w.cards)).map(c => c.id), [id]);
  await own('ideaSay')({id, text: 'We have silver ones.', position: STAND});
  // A linked idea of another project, and another project's request, are not theirs to read.
  await s.idea({id: pets, links: [{to: id, kind: 'strengthens', why: 'For shy dogs'}]});
  assert.deepEqual([(await s.i.one({id}, s.w.cards)).links, (await s.i.one({id})).links.length], [[], 1]);
  assert.ok(!readFileSync(join(s.folder, `ideas/${id}.md`), 'utf8').includes('quiet walks'));
  await assert.rejects(own('ideaSay')({id: pets, text: 'Hm', position: STAND}), /not for the Cards lead/);
  await assert.rejects(own('idea')({title: 'Cat cinema', projects: ['Pets'], ...OWN}), /not for the Cards lead/);
  await assert.rejects(own('ideasFill')({ideas: []}), /Only the main lead/);
});

test('drawings and words that could do harm are refused; their pictures stay, and a drawing on one comes back as an answer', async t => {
  const s = await start(t);
  const {id} = await s.idea({title: 'Map of quiet walks', projects: ['Pets'], ...OWN});
  for (const bad of ['<b onclick="x">', '![x](https://example.com/x.png)', '```svg\n<svg viewBox="0 0 1 1"><script>1</script></svg>\n```', '```svg\n<svg viewBox="0 0 1 1"><image href="https://example.com"/></svg>\n```', '```svg\n<svg viewBox="0 0 1 1"><rect/onload="x"/></svg>\n```', '```svg\n<svg viewBox="0 0 1 1"><svg:script>1</svg:script></svg>\n```', '```mermaid\nflowchart TD']) await assert.rejects(s.idea({id, sections: {how: bad}}), undefined, bad);
  await assert.rejects(s.idea({id, cover: 'words'}), /drawing/);
  await s.idea({id, sections: {how: '**Tap** a park.\n\n```svg\n<svg viewBox="0 0 10 10"><rect width="4" height="4" fill="var(--c1)"/></svg>\n```'}});
  writeFileSync(join(s.w.root, 'map.png'), Buffer.from('\x89PNG\r\n\x1a\npicture', 'latin1'));
  await s.idea({id, files: [{file: join(s.w.root, 'map.png'), label: 'The map', section: 'how'}]});
  s.w.minute += 60 * 1440;
  const [file] = (await s.i.one({id})).files;
  assert.deepEqual([file.label, file.section, file.kind], ['The map', 'how', 'picture'], 'also after 60 days');
  await s.i.taps.draw({id, file: file.id, mime: 'image/png', data: Buffer.from('\x89PNG\r\n\x1a\ndrawn', 'latin1').toString('base64')});
  const one = await s.i.one({id});
  assert.deepEqual([one.files.length, one.files[1].by, one.talk.at(-1).about.label], [2, 'owner', 'The map, with your marks']);
  await assert.rejects(s.i.taps.draw({id, file: file.id, mime: 'text/html', data: 'eA=='}), /no drawing/);
});

test('it is filled once, with at most eight, tied by their titles', async t => {
  const s = await start(t);
  const ideas = ['Dog radio', 'Cat cinema'].map(title => ({title, projects: ['Pets'], ...OWN}));
  ideas[1].links = [{to: 'Dog radio', kind: 'grew'}];
  await assert.rejects(s.fill({ideas: Array.from({length: 9}, (_, n) => ({...ideas[0], title: `x${n}`}))}), /up to 8/);
  await s.fill({ideas});
  await assert.rejects(s.fill({ideas}), /already/);
  assert.deepEqual((await s.cards()).map(c => c.title), ['Dog radio', 'Cat cinema'], 'the best first');
  await s.idea({title: 'Bird library', projects: ['Pets'], ...OWN});
});

test('a damaged file costs at most the last change', async t => {
  const s = await start(t);
  await s.i.taps.add({text: 'A map of quiet walks'});
  await s.i.taps.add({text: 'Dog radio'});
  writeFileSync(join(s.folder, 'ideas.json'), '{"ideas": {');
  assert.equal((await s.make().view()).ideas.length, 1);
  await s.make().taps.add({text: 'Cat cinema'});
  writeFileSync(join(s.folder, 'ideas.json'), '{"ideas": null}');
  assert.equal((await s.make().view()).ideas.length, 1);
});
