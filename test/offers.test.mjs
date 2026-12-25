import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createOffers, createOffersNight, unfounded} from '../src/offers.mjs';

const DAY = 86_400_000;
const usage = {runs: 1, input: 0, output: 0, dollars: 0};
const area = {name: 'Kites', offers: {unread: [{sources: 'fees', say: 'NOT CERTAIN: own rates could not be read'}]}};

/** A shop whose fee stands in its code; the writer also claims a trial that is nowhere. */
const shop = t => {
  const folder = mkdtempSync(join(tmpdir(), 'offers-'));
  mkdirSync(join(folder, 'memory'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const w = {fee: 1000, clock: Date.parse('2027-06-15T04:00:00'), asked: 0, down: false, broken: false, told: []};
  const code = () => `const FEE_BPS = ${w.fee};`;
  const given = {
    folder, areas: () => [area], now: () => w.clock,
    sources: async () => {
      if (w.down) throw new Error('no answer');
      return [{name: 'kites/fees.ts', text: `// what we keep\n${code()}\nfree until 2027-06-19`}];
    },
    model: async ({system, prompt}) => {
      if (w.broken) throw new Error('no limits left');
      w.asked++;
      const words = `FEE_BPS = ${w.fee}`;
      const answer = system.startsWith('You check') ? {lines: prompt.split('THE PAGE\n')[1].split('\n').map((_, n) => ({n, verdict: 'right'})), missing: []}
        : {lines: [{group: 'Sellers', text: `Kites keeps ${w.fee / 100}% of each sale.`, quotes: [{source: 'kites/fees.ts', words}]}, {group: 'Sellers', text: 'The first 14 days are free.', quotes: [{source: 'kites/fees.ts', words}]}, ...(w.offer && prompt.includes('Today is 2027-06-1') ? [{group: 'Sellers', text: 'Until 2027-06-19 selling is free.', quotes: [{source: 'kites/fees.ts', words: 'free until 2027-06-19'}]}] : [])]};
      return {text: JSON.stringify(answer), usage};
    },
  };
  const offers = createOffers(given);
  return {w, offers, night: createOffersNight({...given, offers, tell: async text => w.told.push(text)})};
};

test('a line stays only when its words and numbers stand in the sources', () => {
  const sources = [{name: 'a', text: 'feeBps:  1000\nMIN_CENTS = 300\nstaff: 4\nTrial of 14 days, then $1,500 a year'}, {name: 't, in cents', table: true, text: 'Raw,Standard,0,20,1500'}];
  const line = (text, words, source = 'a') => unfounded({text, quotes: [{source, words}]}, sources);
  const proven = [['We keep 10%.', 'feeBps: 1000'], ['At least $3.', 'MIN_CENTS = 300'], ['$1,500 a year after 14 days.', 'Trial of 14 days, then $1,500 a year'], ['Up to four staff.', 'staff: 4'], ['$15 within 20 days.', 'Raw,Standard,0,20,1500', 't, in cents']];
  for (const [text, words, source] of proven) assert.equal(line(text, words, source), null, text);
  const not = [
    ['We keep 12%.', 'feeBps: 1000'], ['The fee is $300.', 'MIN_CENTS = 300'], ['It costs 1000 dollars.', 'feeBps: 1000'], ['$500 a year.', 'Trial of 14 days, then $1,500 a year'],
    ['The discount is 14%.', 'Trial of 14 days, then $1,500 a year'], ['Two months are free.', 'Trial of 14 days, then $1,500 a year'], ['We keep 4%.', 'staff: 4'],
  ];
  for (const [text, words] of not) assert.match(line(text, words) ?? '', /stands in none/, text);
  assert.match(line('We keep 10%.', 'feeBps: 2000'), /does not stand/);
  assert.match(line('We keep 10%.', 'feeBps: 1000', 'b'), /no source/);
});

test('the page is written once, checked nightly at no cost, and the lead hears of a changed fee once', async t => {
  const {w, offers, night} = shop(t);
  await offers.offers({check: true});
  assert.match(await offers.page('Kites'), /checked against it on 2027-06-15[\s\S]*keeps 10% of each sale\. \(NOT CERTAIN: own rates could not be read\)/);
  assert.doesNotMatch(await offers.page('Kites'), /14 days/, 'what no source says is left out');
  const before = w.asked;
  await night.tick();
  assert.deepEqual([w.asked, w.told.length], [before, 0]);
  w.fee = 1200;
  w.clock += DAY;
  await night.tick();
  await night.tick();
  assert.equal(w.told.length, 1);
  assert.match(w.told[0], /now: Kites keeps 12%[\s\S]*was: Kites keeps 10%/);
  assert.ok((await offers.lines()).some(l => l.over && /10%/.test(l.text)));
});

test('an offer that ended is taken off, though nothing else changed', async t => {
  const {w, offers} = shop(t);
  w.offer = true;
  await offers.offers({check: true});
  assert.match(await offers.page('Kites'), /Until 2027-06-19/);
  w.clock += 5 * DAY;
  await offers.offers({check: true});
  assert.doesNotMatch(await offers.page('Kites'), /Until 2027-06-19/);
});

test('sources that cannot be read leave the page as it is and say so', async t => {
  const {w, offers, night} = shop(t);
  await offers.offers({check: true});
  w.down = true;
  for (let n = 0; n < 4; n++) {
    w.clock += DAY;
    await night.tick();
  }
  assert.match(await offers.page('Kites'), /NOT CHECKED since 2027-06-15[\s\S]*keeps 10%/);
  assert.equal(w.told.length, 1);
  assert.match(w.told[0], /could not be checked for three nights/);
  assert.match((await offers.lines())[0].text, /keeps 10%.*NOT CERTAIN.*NOT CHECKED since/, 'the search says it too');
});

test('when the price changed and the page cannot be written anew, the old price is marked at once', async t => {
  const {w, offers} = shop(t);
  await offers.offers({check: true});
  Object.assign(w, {fee: 1200, broken: true});
  await offers.offers({check: true});
  assert.match(await offers.page('Kites'), /NOT CHECKED since .*the sources have changed[\s\S]*keeps 10%/);
  w.broken = false;
  await offers.offers({check: true});
  assert.doesNotMatch(await offers.page('Kites'), /NOT CHECKED|10%/);
  w.clock += 3 * DAY;
  assert.match(await offers.page('Kites'), /NOT CHECKED since .*nobody looked/);
});
