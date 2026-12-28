import './setup.mjs';
// The server and the pane are renewed one after the other, so an answer may be of the version before: something is missing in it.
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {FAKE, FAKE_OWNER} from './fixtures/pane-answers.mjs';
import {noTern, openPane} from './helpers/pane.mjs';

const SAID = 'This page has a fault';
/** Each page with the answers it is made of. */
const PAGES = [
  ['today', null, ['requests', 'needs', '/ready/list', 'leads', '/owner/shows', '/owner/talk-list']], ['needs', null, ['needs', 'nightView', '/owner/shows']], ['ideas', null, ['ideas']], ['requests', null, ['requests', '/owner/shows']], ['done', null, ['requests', '/owner/shows']], ['todos', null, ['todos']],
  ['agents', null, ['agents']], ['releases', null, ['train']], ['work', 'Running', ['workView']], ['system', 'Mac', ['machine', 'room']], ['system', 'Routines', ['routines', 'mapStatus']],
  ['system', 'AI plans', ['plansView']], ['system', 'Permissions', ['trustView']], ['system', 'Connections', ['/first/view', '/owner/sources']], ['system', 'Memory', ['/owner/memory-list']],
];

/** Without each of its parts in turn, then with every list and text in it empty. Those the pane itself insists on are another test's. */
const older = value => (value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).map(key => [`no ${key}`, Object.fromEntries(Object.entries(value).filter(([k]) => k !== key))]) : []);
const empty = value => (Array.isArray(value) ? [] : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, empty(v)])) : typeof value === 'string' ? '' : value);

test('no page breaks on an answer of the version before, or on an empty one', {skip: noTern}, async t => {
  const shown = {title: 'A list', at: Date.now(), files: [{kind: 'text', file: '/nowhere/1.md'}]};
  const all = {...FAKE, ...FAKE_OWNER, '/owner/shows': {shows: [{...shown, id: 'show-00000001'}, {...shown, id: 'show-00000002', seenAt: 1, gone: 'something new'}, {...shown, id: 'show-00000003', ask: 'Use it?', go: 'It is used.', stand: {state: 'asks', open: ['0']}}, {...shown, id: 'show-00000004', ask: 'Mend two?', go: 'They are mended.', parts: [{id: '1', title: 'A', line: 'a'}, {id: '2', title: 'B', line: 'b', how: 'go'}], stand: {state: 'asks', open: ['1']}}]}};
  const pane = await openPane(t, 'today', {seed: ({answerWith}) => Object.entries(all).forEach(([method, value]) => answerWith(JSON.stringify(value), method)), faults: true});
  await pane.shows('Weekly call with the shop');
  await pane.tell('wait 500');
  const faults = () => readdirSync(join(pane.dir, 'logs')).flatMap(name => readFileSync(join(pane.dir, 'logs', name), 'utf8').split('\n')).filter(l => /handler failed/.test(l)).map(l => l.replace(/^.*?(?:went on: |error=")/, '').slice(0, 220));
  const go = async ([tab, sub]) => {
    await pane.tab(tab);
    if (sub) await pane.sub(sub);
  };
  /** Reads the page anew, until this answer was given and drawn. */
  const read = async method => {
    const n = pane.asked(method).length;
    // A page that is being read is not read again, so it is told once more now and then.
    for (let i = 0; i < 160 && pane.asked(method).length === n; i++) {
      if (i % 12 === 0) await pane.tell('key r');
      await new Promise(done => setTimeout(done, 25));
      await pane.tell('wait 20');
    }
    for (let i = 0; i < 5; i++) await pane.tell('wait 20');
    if (pane.asked(method).length === n) unread.add(method);
    tried++;
  };
  let tried = 0;
  const unread = new Set();
  const found = [];
  for (const [tab, sub, methods] of PAGES) {
    await go([tab, sub]);
    await pane.tell('wait 500');
    for (const method of methods) {
      if (!all[method]) {
        all[method] = await pane.api(method);
        pane.answerWith(JSON.stringify(all[method]), method);
      }
      if (unread.has(method)) break;
      for (const [what, answer] of [...older(all[method]), ['all empty', empty(all[method])]]) {
        pane.answerWith(JSON.stringify(answer), method);
        await read(method);
        if ((await pane.drawn()).includes(SAID)) found.push(`${sub ?? tab}: ${method}, ${what}`);
      }
      pane.answerWith(JSON.stringify(all[method]), method);
      await read(method);
    }
  }
  t.diagnostic(`${tried} answers`);
  assert.deepEqual([...unread], [], 'every answer was asked for');
  assert.deepEqual([...found, ...new Set(faults())], []);
});

test('a page that cannot be drawn says so, the others go on, and the lead is told once', {skip: noTern}, async t => {
  const pane = await openPane(t, 'today', {seed: ({answerWith}) => Object.entries(FAKE).forEach(([method, value]) => answerWith(JSON.stringify(value), method)), faults: true});
  await pane.shows('Weekly call with the shop');
  await pane.tell('wait 500');
  pane.answerWith(JSON.stringify({...FAKE.requests, projects: [7]}), 'requests');
  await pane.tab('requests');
  await pane.shows(SAID);
  await pane.until(() => pane.replies('/owner/page-fault').length === 1, 'the server hears of it');
  assert.deepEqual(pane.replies('/owner/page-fault'), [200]);
  await pane.tab('needs');
  await pane.until(async () => {
    await pane.tell('wait 20');
    return !(await pane.drawn()).includes(SAID);
  }, 'another page is itself');
  await pane.tab('requests');
  await pane.shows(SAID);
  pane.answerWith(JSON.stringify(FAKE.requests), 'requests');
  const again = (await pane.tell('tree .sf-button')).nodes.find(n => n.text === 'Try again');
  await pane.hit(again.rect);
  await pane.shows('Reminders on weekends');
  assert.equal(pane.replies('/owner/page-fault').length, 1);
});
