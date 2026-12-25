import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createMemory} from '../src/memory.mjs';
import {sortPages} from '../src/memory-topics.mjs';
import {createMemoryView} from '../src/memory-view.mjs';

const NOW = Date.parse('2027-06-15T10:00:00');
const TOPICS = [{name: 'Kites', about: 'the shop', groups: ['Cloth', 'Money']}, {name: 'Home', about: 'the house', groups: ['Garden']}];
let n = 0;
const note = (text, names, more = {}) => ({about: names.map(name => ({name, kind: ['Kites', 'Home'].includes(name) ? 'project' : 'topic'})), at: NOW - 1000 * n, learned: NOW, type: 'said', text, place: 'chat', source: `s${++n}`, ...more});

const world = async t => {
  const folder = mkdtempSync(join(tmpdir(), 'topics-'));
  const memory = createMemory({folder, keyOf: async () => Buffer.alloc(32), now: () => NOW, agents: async () => []});
  t.after(() => {
    memory.close();
    rmSync(folder, {recursive: true, force: true});
  });
  for (const name of ['Kites', 'Home']) await memory.remember({name, kind: 'project', source: 'Kim'});
  const store = memory.store();
  const facts = (name, count, others) => store.absorb(Array.from({length: count}, (_, i) => note(`${name} fact ${n} ${i}`, [name, ...others])));
  await facts('Payhub', 3, ['Kites']);
  await facts('Payhub', 3, ['Home']);
  await facts('Silk tails', 6, ['Kites']);
  await facts('Tail silk', 2, ['Kites']);
  await facts('Rope', 5, ['Kites']);
  const id = name => store.pagesNamed(name)[0].id;
  const view = createMemoryView({memory, recall: {look: async () => ({hits: []})}, topics: () => TOPICS, now: () => NOW});
  /** Sorts as the names say, and takes any two that both speak of tails for one. */
  const ask = async ({system, prompt}) => {
    if (system.startsWith('You are shown')) return {pairs: prompt.split('\n').map(l => JSON.parse(l)).map(p => ({n: p.n, is: p.pages.every(x => /tail/i.test(x.name)) ? 'same' : 'different'}))};
    const [all, sort] = prompt.split('To sort:\n').map(part => part.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)));
    return {pages: sort.map(p => ({
      n: p.n, same: /tail/i.test(p.name) ? all.find(a => a.id !== p.id && /tail/i.test(a.name))?.id ?? null : null,
      places: p.name === 'Payhub' ? [{project: 'Kites', group: 'Money'}, {project: 'Home', group: 'Garden'}] : [{project: 'Kites', group: 'Cloth'}, {project: 'Nowhere', group: 'Cloth'}],
    }))};
  };
  return {store, view, ask, id, facts};
};
const names = (tree, project, group) => tree.find(p => p.name === project)?.groups.find(g => g.name === group);

test('pages stand under project and group, one of two projects under both, and small ones behind the rest', async t => {
  const {store, view, ask, facts} = await world(t);
  await facts('Glue', 1, ['Kites']);
  const {sorted, joined} = await sortPages(store, ask, TOPICS);
  assert.deepEqual([sorted, joined], [5, ['Tail silk into Silk tails']]);
  const tree = await view.topics();
  assert.deepEqual(names(tree, 'Kites', 'Cloth').pages.map(p => p.name).sort(), ['Rope', 'Silk tails']);
  assert.deepEqual(names(tree, 'Kites', 'Cloth').smaller.map(p => p.name), ['Glue']);
  assert.deepEqual([names(tree, 'Kites', 'Money'), names(tree, 'Home', 'Garden')].map(g => g.pages[0].name), ['Payhub', 'Payhub']);
  assert.deepEqual(tree.map(p => p.name), ['Kites', 'Home']);
});

test('opened from a project its own part comes first', async t => {
  const {view, id} = await world(t);
  const {facts} = await view.page({id: id('Payhub'), project: 'Kites'});
  assert.deepEqual(facts.map(f => f.projects[0]), ['Kites', 'Kites', 'Kites', 'Home', 'Home', 'Home']);
});

test('where Kim puts a page counts for good', async t => {
  const {store, view, ask, id} = await world(t);
  await view.move({id: id('Rope'), places: [{project: 'Home', group: 'Garden'}]});
  await assert.rejects(view.move({id: id('Rope'), places: [{project: 'Home', group: 'Cloth'}]}), /one of its groups/);
  await sortPages(store, ask, TOPICS);
  store.place(id('Rope'), [{project: 'Kites', part: 'Cloth'}]);
  assert.deepEqual((await view.page({id: id('Rope')})).places, [{project: 'Home', group: 'Garden', byOwner: true}]);
});

test('two joined pages come apart as they were, and are not joined again by themselves', async t => {
  const {store, view, ask, id, facts} = await world(t);
  await store.absorb([note('Both are made of silk.', ['Silk tails', 'Tail silk'])]);
  await sortPages(store, ask, TOPICS);
  const one = id('Silk tails');
  assert.equal(id('Tail silk'), one, 'its old name finds it');
  assert.equal(store.countOf(one), 9);
  await facts('Tail silk', 1, ['Kites']);
  const [{id: joined, name}] = await view.joined();
  assert.equal(name, 'Tail silk');
  await view.split({joined});
  assert.notEqual(id('Tail silk'), one);
  assert.deepEqual([store.countOf(one), store.countOf(id('Tail silk'))], [8, 3], 'what came since stays');
  assert.deepEqual((await view.page({id: one})).aka, []);
  assert.deepEqual(await sortPages(store, ask, TOPICS), {sorted: 0, joined: []});
  assert.deepEqual(await view.joined(), []);
  await assert.rejects(view.split({joined}), /undone already/);
});

test('a new page is not made when its project has it under a shorter name', async t => {
  const {store, id, facts} = await world(t);
  await facts('Kites Rope', 1, ['Kites']);
  assert.equal(id('Kites Rope'), id('Rope'));
  await facts('Home Rope', 1, ['Home']);
  assert.equal(store.pagesNamed('Home Rope')[0].id === id('Rope'), false);
});

test('a page goes with what it shares most with for its size, never with a whole project', async t => {
  const {store, view, id, facts} = await world(t);
  await facts('Silk tails', 40, ['Kites', 'Shop']);
  await facts('Rope', 3, ['Kites', 'Shop']);
  await facts('Rope', 3, ['Kites', 'Knots']);
  const tied = (await view.page({id: id('Rope')})).goesWith;
  assert.deepEqual(tied.map(p => p.name), ['Knots', 'Shop']);
  assert.ok(store.goesWith(id('Rope')).every(p => p.kind !== 'project'));
});
