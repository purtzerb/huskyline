import './setup.mjs';
// Subjects as Kim sees them on the phone.
import assert from 'node:assert/strict';
import {cpSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {FAKE, FAKE_OWNER} from './fixtures/pane-answers.mjs';
import {noTern, openPane} from './helpers/pane.mjs';

test('a subject opens with its sentence, its main block and what is near, the rest behind one line, above its talk; what a tap opens there leads back', {skip: noTern}, async t => {
  const at = Date.now();
  let report;
  const pane = await openPane(t, 'today', {
    phone: true, config: {features: {chatWindow: true}, areas: []}, prepare: dir => writeFileSync((report = join(dir, 'Flyer.md')), '# The plan\nAbout 20 people in the first week.'),
    seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER}).forEach(([method, value]) => answerWith(JSON.stringify(value), method)),
  });
  const marketing = {id: 'subject:marketing', name: 'Marketing', at, sleeps: false, line: 'The spring flyer goes out on March 1', nowAt: at - 3_600_000, now: [{text: 'The spring flyer goes out on March 1', line: '200 copies, two days of work'}], holds: []};
  const numbers = {id: 'numbers-visitors', kind: 'numbers', title: 'Visitors', place: 'main', line: '12 people came yesterday', at: at - 6 * 60_000, figures: [{label: 'This week', value: '48'}], compare: {label: 'What one costs', rows: [{label: 'Flyers', value: '$0.40'}]}, days: {label: 'People a day', points: [{day: '2027-03-01', value: 36}, {day: '2027-03-02', value: 12}]},
    problems: [{text: 'PostHog gave no answer: it is not there', since: at - 6 * 60_000}]};
  pane.answerWith(JSON.stringify({id: marketing.id, name: 'Marketing', sentence: '12 people came yesterday, and 3 of them stayed.', blocks: [numbers, {id: 'now', kind: 'now', title: 'Now', line: marketing.line, items: marketing.now, at: marketing.nowAt}, {id: 'decide', kind: 'decide', title: 'To decide', line: '1 point is open: Which paper?', items: [], open: ['Which paper?'], waits: 0},
    {id: 'calendar', kind: 'calendar', title: 'Calendar', place: 'near', line: 'Mon, Mar 1: It goes out', items: [{when: 'Mon, Mar 1', text: 'It goes out'}, {when: 'Fri, Feb 26', text: 'It was printed', past: true}]},
    {id: 'decided', kind: 'decided', title: 'Decided', line: '1 · Flyers first, posters after them', items: [{text: 'Flyers first, posters after them', words: 'flyers first then', at}]},
    {id: 'files', kind: 'files', title: 'Files', line: '4 things belong to it', items: [{thing: 'idea:i-000001'}, {file: report, label: 'The first flyer'}, {thing: 'request:r-000002'}, {thing: 'request:r-ffffff'}]},
    {id: 'page-map', kind: 'page', title: 'The map', line: 'Tap to use it here', url: 'http://127.0.0.1:9/'}]}), '/owner/subject');
  pane.answerWith(JSON.stringify({subjects: [marketing, {id: 'subject:trip', name: 'The trip', at: at - 40 * 86_400_000, sleeps: true, now: [], holds: []}]}), '/owner/subjects');
  pane.answerWith(JSON.stringify({...FAKE_OWNER['/owner/talk'], id: marketing.id, title: 'Marketing', line: marketing.line, seenAt: at, decided: [{id: 'd-1', text: 'Flyers first, posters after them', words: 'flyers first then', at: at - 7_200_000}],
    talk: [{id: 'a'.repeat(12), by: 'owner', text: 'Which flyer works best?', at: at - 300_000}, {id: 'b'.repeat(12), by: 'lead', text: 'None is out yet. The first numbers come on **March 10**.', at: at - 240_000}]}), '/owner/talk');
  await pane.tab('chat');
  await pane.sub('Subjects');
  for (const text of ['Marketing', 'The spring flyer', 'Asleep · 1', 'New subject']) await pane.shows(text);
  if (process.env.WB_PICTURES) cpSync((await pane.tell('shot pane')).png, join(process.env.WB_PICTURES, 'subjects.png'));
  await pane.press('s-subject-marketing');
  const tap = async block => {
    await pane.tell('wait 900');
    // With a finger: a click counts as typing there, and then the page is folded away.
    await pane.hit((await pane.tell(`tree [data-id$='${block === 'rest' ? 'near.rest' : `b-${block}`}.head']`)).nodes[0].rect);
  };
  // The list of all else begins where the field stands.
  const up = async () => {
    for (const line of ['wait 900', 'touch down 1 190 600', 'touch move 1 190 300 steps 8', 'touch up 1 190 300', 'wait 1500']) await pane.tell(line);
  };
  for (const text of ['3 of them stayed', '48', 'People a day', '$0.40', 'Read 6 min ago', 'PostHog gave no answer', 'Mon, Mar 1: It goes out', 'Everything else', 'Which flyer works best?']) await pane.shows(text);
  assert.ok(!(await pane.drawn()).includes('200 copies'), 'the rest is one line until it is tapped');
  assert.ok(!(await pane.drawn()).includes('4 things belong to it'));
  assert.ok(!(await pane.drawn()).includes('flyers first then'), 'what was decided stands in its block, and not again over the talk');
  assert.ok(pane.asked('/owner/talk').every(({most}) => most === 4), 'its talk is near, with what was said last');
  await tap('rest');
  await pane.shows('4 things belong to it');
  for (const [block, texts] of [['calendar', ['Over · 1']], ['now', ['200 copies']], ['decided', ['flyers first then']]]) {
    const head = async () => (await pane.tell(`tree [data-id$='b-${block}.head']`)).nodes[0].rect[1];
    await pane.tell('wait 900');
    const before = await head();
    await tap(block);
    for (const text of texts) await pane.shows(text);
    await pane.tell('wait 600');
    assert.ok(Math.abs((await head()) - before) <= 2, `${block} opens downwards from where it stands: ${before}, ${await head()}`);
    await tap(block);
    await pane.until(async () => (await pane.tell('wait 100'), !(await pane.drawn()).includes(texts[0])), 'it is folded again');
  }
  if (process.env.WB_PICTURES) cpSync((await pane.tell('shot pane')).png, join(process.env.WB_PICTURES, 'marketing.png'));
  await up();
  await tap('page-map');
  await pane.shows('Full page');
  await pane.tell('wait 900');
  await pane.press('layer.sheet.top.close');
  await pane.shows('4 things belong to it');
  await up();
  await tap('files');
  await pane.shows('The first flyer');
  await pane.tell('wait 500');
  await pane.press('file2');
  await pane.shows('About 20 people in the first week.');
  assert.ok(!(await pane.drawn()).includes('Say something about this'), 'a report is talked about in its subject');
  await pane.tell('wait 900');
  await pane.press('layer.sheet.top.close');
  await pane.shows('Which flyer works best?');
  await pane.tell('wait 900');
  await pane.press('layer.sheet.top.close');
  await pane.until(async () => (await pane.tell('wait 100'), (await pane.tell('tree .sf-overlay')).nodes.length === 0), 'closed');
  await pane.press('raising-making');
  await pane.until(async () => (await pane.tell("tree [data-id$='field-subject-new']")).nodes.length === 1, 'the field');
  await new Promise(done => setTimeout(done, 500));
  await pane.tell('type "Garden"');
  await pane.press('new.row.send');
  await pane.until(() => pane.asked('/owner/subject-add').length === 1, 'it is made');
  assert.deepEqual(pane.asked('/owner/subject-add'), [{name: 'Garden'}]);
  await pane.shows('Say something about this');
});

test('the first time a subject opens at its page, after that a long talk at what was said last, and while they write the page is folded away', {skip: noTern}, async t => {
  const at = Date.now() - 3_600_000;
  const id = 'subject:marketing';
  const pane = await openPane(t, 'today', {phone: true, config: {features: {chatWindow: true}, areas: []}, seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER}).forEach(([method, value]) => answerWith(JSON.stringify(value), method))});
  const said = Array.from({length: 20}, (_, i) => ({id: String(i).padStart(12, '0'), by: i % 2 ? 'lead' : 'owner', text: `Message ${i + 1}. ${'It is quiet there early. '.repeat(6)}`, at: at + i * 1000}));
  pane.answerWith(JSON.stringify({subjects: [{id, name: 'Marketing', at, sleeps: false, now: [], holds: []}]}), '/owner/subjects');
  pane.answerWith(JSON.stringify({id, name: 'Marketing', sentence: '12 people came yesterday.', blocks: [{id: 'now', kind: 'now', title: 'Now', place: 'main', line: 'x', at, items: Array.from({length: 6}, (_, i) => ({text: `Flyer ${i + 1}`, line: '200 copies'}))}]}), '/owner/subject');
  pane.answerWith(JSON.stringify({...FAKE_OWNER['/owner/talk'], id, title: 'Marketing', line: '', seenAt: Date.now(), talk: said.slice(-4), earlier: 16}), '/owner/talk');
  const y = async text => (await pane.tell('tree .sf-text, .sf-md')).nodes.findLast(n => n.text?.startsWith(text))?.rect;
  const seen = async text => {
    const [, top, , height] = (await y(text)) ?? [0, -1, 0, 0];
    return height > 0 && top > 80 && top < 740;
  };
  const opened = async () => {
    await pane.press('s-subject-marketing');
    await pane.shows('Message 20.');
    for (let i = 0; i < 4; i++) await pane.tell('wait 600');
  };
  await pane.tab('chat');
  await pane.sub('Subjects');
  await pane.shows('Marketing');
  await pane.tell('wait 900');
  await opened();
  assert.deepEqual([await seen('12 people came'), await seen('Message 20.')], [true, false], 'the first time they see its page');
  await pane.press('field-about-subject-marketing');
  await pane.tell('size 390 510 3');
  for (let i = 0; i < 4; i++) await pane.tell('wait 600');
  const typing = (await y('Message 20.')) ?? [];
  assert.ok(typing[1] > 80 && typing[1] < 420, `what was said last is over the field: ${typing}`);
  assert.ok(!((await y('12 people came'))?.[3] > 0), 'its page is folded away');
  await pane.tell('size 390 844 3');
  await pane.press('layer.sheet.top.close');
  await pane.until(async () => (await pane.tell('wait 100'), (await pane.tell('tree .sf-overlay')).nodes.length === 0), 'closed');
  await opened();
  assert.deepEqual([await seen('12 people came'), await seen('Message 20.')], [false, true], 'after that what was said last');
});
