import './setup.mjs';
// The Chat page as Kim sees it on the phone, over a made-up lead chat.
import assert from 'node:assert/strict';
import {cpSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {FAKE} from './fixtures/pane-answers.mjs';
import {leadChat} from './helpers/lead-chat.mjs';
import {BLOCK, noTern, openPane} from './helpers/pane.mjs';

const open = async (t, {phone = true} = {}) => {
  let lead;
  const pane = await openPane(t, 'today', {
    phone, size: [1512, 900], config: {features: {chatWindow: true}, areas: []}, more: dir => ({HUSKYLINE_LEAD: join(dir, 'home/lead')}),
    prepare: async dir => {
      lead = await leadChat(join(dir, 'home'), join(dir, 'inbox'));
      lead.said('How is the garden gate?');
      lead.calls('t1', 'bash', {command: 'cat gate.md', i: 'Reading the plan'});
      lead.result('t1', 'bash', 'Blue paint');
      lead.answers('It gets blue paint.');
    },
  });
  const say = async text => {
    await pane.press('field-chat-say');
    await pane.tell(`type ${JSON.stringify(text)}`);
    await pane.press('write.row.send');
  };
  return {...pane, lead, say};
};

test('Kim talks with the lead without leaving the pane, and keeps what did not go', {skip: noTern}, async t => {
  const {tab, shows, say, lead, until, drawn, tell} = await open(t);
  await tab('chat');
  await shows('It gets blue paint.');
  assert.match(await drawn(), /How is the garden gate\?/);
  await say('And the bench?');
  await shows('And the bench?');
  const got = await until(() => {
    const texts = lead.takes();
    return texts.length > 0 && texts;
  }, 'the lead gets it');
  assert.equal(got.length, 1);
  assert.match(got[0], /^And the bench\?\n/);
  lead.reads(got);
  await shows('Working');
  lead.answers('Oak, by the pond.');
  await shows('Oak, by the pond.');
  await until(async () => {
    await tell('wait 50');
    const all = await drawn();
    return all.split('And the bench?').length === all.split('How is the garden gate?').length;
  }, 'it stands there once').catch(async e => assert.fail(`${e.message}\n${await drawn()}`));
  lead.closes();
  await say('One more thing');
  await until(async () => /Not sent|not open|closed/.test(await drawn()), 'it says so');
  assert.match(await drawn(), /One more thing/);
  assert.deepEqual(lead.takes(), []);
});

test('the talk opens at its newest, and a second tap on Chat leads back there', {skip: noTern}, async t => {
  const {tab, tell, shows, lead, until, dir} = await open(t);
  assert.ok(dir);
  for (let i = 0; i < 30; i++) lead.answers(`Bed ${i} gets beans.\n\nAnd a row of marigolds.`);
  lead.answers('That was the last bed.');
  const inSight = async () => {
    await tell('wait 100');
    const last = (await tell('tree .sf-md')).nodes.findLast(n => n.text?.includes('the last bed'));
    return last && last.rect[1] > 60 && last.rect[1] < 760;
  };
  await tab('chat');
  await shows('the last bed');
  await until(inSight, 'the newest is in sight');
  for (const line of ['touch down 1 195 300', 'touch move 1 195 700 steps 8', 'touch up 1 195 700', 'wait 900']) await tell(line);
  assert.ok(!(await inSight()), 'further up');
  await tab('chat');
  await until(inSight, 'back at the newest');
});

test('Kim finds what was said long ago, looks at it, and is back at the newest', {skip: noTern}, async t => {
  const {tab, tell, shows, press, lead, until, drawn, reach} = await open(t);
  for (let i = 0; i < 60; i++) lead.answers(`Bed ${i} gets beans.`);
  await tab('chat');
  await shows('Bed 59 gets beans.');
  await tell('wait 300');
  await tell('click "[data-id$=\'help\']"');
  // It rises for a moment.
  await tell('wait 600');
  await press('finds.find');
  await press('field-chat-find');
  await tell('type "blue paint"');
  await press('find.go');
  await press('.h1');
  await shows('What was found');
  assert.match(await drawn(), /How is the garden gate/);
  await press('find.back');
  await shows('Back to the talk');
  await tell('wait 300');
  await press('find.back');
  await tell('wait 300');
  await until(async () => {
    await tell('wait 50');
    const last = (await tell('tree .sf-md')).nodes.findLast(n => n.text?.includes('Bed 59'));
    return last && last.rect[1] > 60 && last.rect[1] < 760;
  }, 'the talk stands at its newest').catch(async e => assert.fail(`${e.message}\n${(await drawn()).slice(-900)}`));
  assert.ok(reach);
});

test('a file the lead names opens in the sheet with a tap', {skip: noTern}, async t => {
  const {tab, tell, shows, press, lead, dir} = await open(t);
  writeFileSync(join(dir, 'home/beds.csv'), 'Bed one gets beans, bed two gets peas.');
  lead.answers(`All beds stand in \`${join(dir, 'home/beds.csv')}\`.`);
  await tab('chat');
  await shows('All beds stand in');
  await tell('wait 300');
  await press('files.f1');
  await shows('bed two gets peas');
});

test('while the server is away the talk stays, says so quietly, and goes on by itself', {skip: noTern}, async t => {
  const {tab, tell, shows, lead, until, drawn, answerWith, stopServer, startServer} = await open(t);
  const gone = text => until(async () => {
    await tell('wait 100');
    return !(await drawn()).includes(text);
  }, `“${text}” is gone`, 30);
  await tab('chat');
  await shows('It gets blue paint.');
  stopServer();
  await shows('Reconnecting…');
  assert.match(await drawn(), /It gets blue paint\./);
  lead.answers('Said meanwhile.');
  await startServer();
  await shows('Said meanwhile.');
  await gone('Reconnecting…');
  // A server that is just starting may know nothing yet.
  answerWith(JSON.stringify({items: []}), '/chat-window/view');
  lead.answers('And one more.');
  await shows('Reconnecting…');
  assert.match(await drawn(), /Said meanwhile\./);
  answerWith(null, '/chat-window/view');
  await shows('And one more.');
  await gone('Reconnecting…');
});

test('a page opened while the server hangs is not left empty, and a new pane shows what was said last', {skip: noTern}, async t => {
  const {tab, tell, shows, until, drawn, answerWith, stopServer} = await open(t);
  answerWith(() => new Promise(() => {}), '/chat-window/view');
  await tab('chat');
  const slow = text => until(async () => {
    await tell('wait 200');
    return (await drawn()).includes(text);
  }, `“${text}”`, 40);
  await slow('Reconnecting…');
  answerWith(null, '/chat-window/view');
  await slow('It gets blue paint.');
  stopServer();
  const before = (await tell('state')).panes.length;
  await tell(`palette "New ${BLOCK} block"`);
  await tell('key Enter');
  await until(async () => {
    await tell('wait 200');
    return (await tell('state')).panes.length > before;
  }, 'a second pane');
  await tab('chat');
  await slow('It gets blue paint.');
  await slow('Reconnecting…');
});

test('who works stands beside the talk on the Mac and as one word on the phone; a tap says what one does', {skip: noTern}, async t => {
  for (const phone of [true, false]) {
    const pane = await open(t, {phone});
    const agents = [{...FAKE.agents.agents[1], goal: 'Make the map open faster on old phones'}, {...FAKE.agents.agents[1], id: 'agent-9', name: 'Shop texts', state: 'reviewing', goal: 'New texts for the shop', doing: ''}];
    await pane.shows('Nothing needs you');
    await pane.tell('wait 500');
    pane.answerWith(JSON.stringify({...FAKE.agents, agents: [FAKE.agents.agents[0], ...agents]}), 'agents');
    pane.answerWith(JSON.stringify(FAKE.agentView), 'agentView');
    await pane.tab('chat');
    await pane.shows('It gets blue paint.');
    await pane.shows('2 working');
    await pane.tell('wait 500');
    const there = async selector => (await pane.tell(`tree ${selector}`)).nodes.filter(n => n.rect[2] > 0);
    // How wide it is counts once it has stayed so for a moment.
    await pane.until(async () => {
      await pane.tell('wait 100');
      return (await there("[data-role='huskyline.beside.list']")).length === (phone ? 0 : 1);
    }, 'the column stands on the Mac only');
    if (process.env.WB_PICTURES) cpSync((await pane.tell('shot pane')).png, join(process.env.WB_PICTURES, `agents-${phone ? 'phone' : 'mac'}.png`));
    if (phone) await pane.press('atwork.open');
    await pane.shows('Make the map open faster on old phones');
    await pane.tell('wait 900');
    await pane.press('w-agent-1.top');
    await pane.shows('The map is twice as fast.');
    if (!phone) {
      const before = (await there("[data-role='huskyline.beside.list']"))[0].rect;
      for (let i = 1; i <= 30; i++) pane.lead.answers(i < 30 ? `Board ${i} is dry.` : 'That is all.');
      await pane.shows('That is all.');
      await pane.tell('wait 900');
      assert.deepEqual((await there("[data-role='huskyline.beside.list']"))[0].rect, before, 'it stays while the talk moves');
    }
    if (process.env.WB_PICTURES) cpSync((await pane.tell('shot pane')).png, join(process.env.WB_PICTURES, `agents-${phone ? 'phone' : 'mac'}-open.png`));
  }
});
