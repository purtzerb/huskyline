import './setup.mjs';
// Subjects as Kim sees them on the phone.
import assert from 'node:assert/strict';
import {cpSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {FAKE, FAKE_OWNER} from './fixtures/pane-answers.mjs';
import {noTern, openPane} from './helpers/pane.mjs';

test('a subject opens with what runs, what belongs to it and its talk; what is opened from there leads back', {skip: noTern}, async t => {
  const at = Date.now();
  let report;
  const pane = await openPane(t, 'today', {
    phone: true, config: {features: {chatWindow: true}, areas: []}, prepare: dir => writeFileSync((report = join(dir, 'Flyer.md')), '# The plan\nAbout 20 people in the first week.'),
    seed: ({answerWith}) => Object.entries({...FAKE, ...FAKE_OWNER}).forEach(([method, value]) => answerWith(JSON.stringify(value), method)),
  });
  const marketing = {id: 'subject:marketing', name: 'Marketing', at, sleeps: false, nowAt: at - 3_600_000, now: [{text: 'The spring flyer goes out on March 1', line: '200 copies, two days of work'}],
    holds: [{thing: 'idea:i-000001', at}, {file: report, label: 'The first flyer', at}, {thing: 'request:r-000002', at}, {thing: 'request:r-ffffff', at}]};
  pane.answerWith(JSON.stringify({subjects: [marketing, {id: 'subject:trip', name: 'The trip', at: at - 40 * 86_400_000, sleeps: true, now: [], holds: []}]}), '/owner/subjects');
  pane.answerWith(JSON.stringify({...FAKE_OWNER['/owner/talk'], id: marketing.id, title: 'Marketing', line: marketing.now[0].text, decided: [{id: 'd-1', text: 'Flyers first, posters after them', words: 'flyers first then', at: at - 7_200_000}],
    talk: [{id: 'a'.repeat(12), by: 'owner', text: 'Which flyer works best?', at: at - 300_000}, {id: 'b'.repeat(12), by: 'lead', text: 'None is out yet. The first numbers come on **March 10**.', at: at - 240_000}]}), '/owner/talk');
  await pane.tab('chat');
  await pane.sub('Subjects');
  for (const text of ['Marketing', 'The spring flyer', 'Asleep · 1', 'New subject']) await pane.shows(text);
  if (process.env.WB_PICTURES) cpSync((await pane.tell('shot pane')).png, join(process.env.WB_PICTURES, 'subjects.png'));
  await pane.press('s-subject-marketing');
  for (const text of ['200 copies', 'Flyers first, posters after them', 'Which flyer works best?', 'What belongs to it · 3']) await pane.shows(text);
  await pane.tell('wait 900');
  if (process.env.WB_PICTURES) cpSync((await pane.tell('shot pane')).png, join(process.env.WB_PICTURES, 'marketing.png'));
  await pane.tell('click "[data-id$=\'fold-held-marketing\'] > .sf-section-head"');
  await pane.shows('The first flyer');
  await pane.tell('wait 500');
  await pane.press('file2');
  await pane.shows('About 20 people in the first week.');
  assert.ok(!(await pane.drawn()).includes('Say something about this'), 'a report is talked about in its subject');
  await pane.tell('wait 900');
  await pane.press('layer.sheet.close');
  await pane.shows('Which flyer works best?');
  await pane.tell('wait 900');
  await pane.press('layer.sheet.close');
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
