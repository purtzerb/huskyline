import './setup.mjs';
// The pages redraw by themselves while Kim types. A phone closes its keyboard when the field leaves the page, even for a
// moment, so these run the pages' own scripts on a small document that lets go of the focus the way a browser does.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {ROOT} from '../src/util.mjs';

class Element {
  childNodes = [];
  parentNode = null;
  dataset = {};
  value = '';
  style = {};
  offsetHeight = 0;
  classes = new Set();
  classList = {
    add: name => this.classes.add(name),
    remove: name => this.classes.delete(name),
    contains: name => this.classes.has(name),
    toggle: (name, on) => (on ? this.classes.add(name) : this.classes.delete(name)),
  };
  constructor(tagName, document) {
    Object.assign(this, {tagName, document});
  }
  get children() {
    return this.childNodes.filter(n => n instanceof Element);
  }
  get isConnected() {
    return this.document.body.contains(this);
  }
  contains(node) {
    for (; node; node = node.parentNode) if (node === this) return true;
    return false;
  }
  remove() {
    if (!this.parentNode) return;
    if (this.contains(this.document.activeElement)) this.document.activeElement = this.document.body;
    this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1);
    this.parentNode = null;
  }
  insert(at, nodes) {
    let index = at;
    for (let node of nodes) {
      if (!(node instanceof Element)) node = Object.assign(new Element('#text', this.document), {textContent: String(node)});
      if (node.parentNode === this && this.childNodes.indexOf(node) < index) index--;
      node.remove();
      node.parentNode = this;
      this.childNodes.splice(index++, 0, node);
    }
  }
  append(...nodes) {
    this.insert(this.childNodes.length, nodes);
  }
  before(...nodes) {
    this.parentNode.insert(this.parentNode.childNodes.indexOf(this), nodes);
  }
  after(...nodes) {
    this.parentNode.insert(this.parentNode.childNodes.indexOf(this) + 1, nodes);
  }
  insertBefore(node, next) {
    this.insert(next ? this.childNodes.indexOf(next) : this.childNodes.length, [node]);
  }
  replaceWith(node) {
    this.before(node);
    this.remove();
  }
  replaceChildren(...nodes) {
    for (const node of [...this.childNodes]) node.remove();
    this.append(...nodes);
  }
  focus() {
    this.document.activeElement = this;
  }
  blur() {
    if (this.document.activeElement === this) this.document.activeElement = this.document.body;
  }
  matches(selectors) {
    return selectors.split(',').some(s => s.trim() === this.tagName);
  }
  getBoundingClientRect() {
    return {top: 0};
  }
  setAttribute() {}
  querySelector() {
    return (this.inner ??= Object.assign(new Element('form', this.document), {elements: {}}));
  }
  /** Every element below this one with the tag. */
  all(tag) {
    return this.children.flatMap(n => [...(n.tagName === tag ? [n] : []), ...n.all(tag)]);
  }
}

const storage = () => Object.defineProperties({}, {
  getItem: {value(key) { return this[key] ?? null; }},
  setItem: {value(key, value) { this[key] = String(value); }},
  removeItem: {value(key) { delete this[key]; }},
});
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
};

/** Runs a page's script against `answers`, which gives what the server says for each path. */
const open = async (page, answers, stored = storage()) => {
  const byId = new Map();
  const document = {
    hidden: false,
    createElement: tag => new Element(tag, document),
    getElementById: id => {
      if (!byId.has(id)) {
        const node = new Element('div', document);
        document.body.append(node);
        byId.set(id, node);
      }
      return byId.get(id);
    },
    querySelector: () => ({content: 'key'}),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  document.body = document.activeElement = new Element('body', document);
  const polls = [];
  Object.assign(globalThis, {document, scrollBy() {}});
  let script = readFileSync(join(ROOT, 'web', page), 'utf8').match(/<script type="module">\n([\s\S]*)<\/script>/)[1];
  const kept = /^import \{(.*)\} from '\/keep\.js';$/m;
  const imports = script.match(kept)?.[1];
  if (imports) script = script.replace(kept, `const {${imports}} = await import('${pathToFileURL(join(ROOT, 'web/keep.js'))}');`);
  const globals = {
    document,
    localStorage: stored,
    sessionStorage: storage(),
    fetch: async (path, options) => ({ok: true, json: async () => structuredClone(answers(path, options?.body && JSON.parse(options.body)))}),
    addEventListener() {},
    setInterval: run => polls.push(run),
    setTimeout: () => 0,
    location: {hash: '', pathname: '/'},
    history: {replaceState() {}},
  };
  const AsyncFunction = (async () => {}).constructor;
  await new AsyncFunction(...Object.keys(globals), script)(...Object.values(globals));
  await settle();
  return {document, $: id => document.getElementById(id), stored, poll: async () => (polls.forEach(run => run()), settle())};
};

const type = (field, words) => {
  field.focus();
  field.value = words;
  field.oninput();
};

const item = (id, more) => ({id, version: 1, updatedAt: 1, kind: 'question', project: 'Walnut', question: `Question ${id}`, background: '', choices: ['On'], accepts: 'On', said: [], earlier: [], askedBy: 'a chat', askedAt: 1, ...more});

test('Needs: nothing is sent by touching a card or a ready comment; a ticked group is rejected with one comment', async () => {
  const lists = {open: [item('a'), item('b', {project: 'ORB'}), item('c')], ready: [], snoozed: [], history: [], count: 3};
  const posts = [];
  const needs = await open('needs.html', (path, body) => {
    if (path !== '/api/needs') posts.push([path, body]);
    return path === '/needs/batch' ? {done: body.items.map(i => i.id), failed: []} : lists;
  });
  const everything = node => [node, ...node.children.flatMap(everything)];
  assert.deepEqual(everything(needs.$('open')).filter(n => n.tagName !== 'button' && (n.onclick || n.ontouchend)), [], 'only buttons do anything');
  const [field] = needs.$('open').all('textarea');
  needs.$('open').all('button').find(b => b.textContent === 'old, not needed').onclick();
  assert.equal(field.value, 'old, not needed');
  assert.deepEqual(posts, []);

  needs.$('select').onclick();
  needs.$('groups').all('button').find(b => b.textContent === 'Walnut (2)').onclick();
  needs.$('bar-words').value = 'later';
  await needs.$('bar-reject').onclick();
  await settle();
  assert.deepEqual(posts.map(([path, body]) => [path, body.action, body.words, body.items.map(i => i.id)]), [['/needs/batch', 'reject', 'later', ['a', 'c']]]);
  assert.equal(needs.$('undo').hidden, false);
});

test('Needs: a tick goes when its item changes under it, and a new tick takes the new version', async () => {
  const lists = {open: [item('a'), item('b')], ready: [], snoozed: [], history: [], count: 2};
  const sent = [];
  const needs = await open('needs.html', (path, body) => {
    if (path === '/needs/batch') sent.push(body.items);
    return path === '/needs/batch' ? {done: [], failed: []} : lists;
  });
  needs.$('select').onclick();
  needs.$('groups').all('button')[0].onclick();
  lists.open = [item('a', {version: 2, updatedAt: 2}), item('b')];
  await needs.poll();
  await needs.$('bar-reject').onclick();
  needs.$('select').onclick();
  needs.$('open').all('button').find(b => b.className === 'tick').onclick();
  await needs.$('bar-reject').onclick();
  assert.deepEqual(sent, [[{id: 'b', version: 1}], [{id: 'a', version: 2}]]);
});

test('Needs: the reply field keeps the keyboard while the list changes around it, and its words outlive a reload', async () => {
  const lists = {open: [item('a')], ready: [], snoozed: [], history: [], count: 1};
  const needs = await open('needs.html', () => lists);
  const [field] = needs.$('open').all('textarea');
  type(field, 'half a sentence');

  lists.open = [item('new'), item('a', {updatedAt: 2, background: 'More to read'})];
  await needs.poll();
  assert.equal(needs.document.activeElement, field, 'its own card changed and another arrived above');
  assert.equal(field.value, 'half a sentence');
  assert.equal(needs.$('open').children.length, 2);

  lists.open = [item('new')];
  await needs.poll();
  assert.equal(needs.document.activeElement, field, 'closed elsewhere while he types');

  const reloaded = await open('needs.html', () => ({...lists, open: [item('a')]}), needs.stored);
  assert.equal(reloaded.$('open').all('textarea')[0].value, 'half a sentence');
});

test('Needs: an answered or snoozed card leaves although its button still has the focus, as on a Mac', async () => {
  for (const label of ['On', '1 hour']) {
    const lists = {open: [item('a')], ready: [], snoozed: [], history: [], count: 1};
    const needs = await open('needs.html', path => {
      if (path === '/needs/answer' || path === '/needs/snooze') lists.open = [];
      return lists;
    });
    const button = needs.$('open').all('button').find(b => b.textContent === label);
    button.focus();
    await button.onclick();
    await settle();
    assert.equal(needs.$('open').children.length, 0, label);
  }
});

test('Needs: one tap answers and the card goes at once; not sent, it comes back and says so; sent, the minute runs under Being done', async () => {
  const lists = {open: [item('a', {kind: 'approval', accepts: 'Yes', choices: ['Yes', 'No'], covers: {}})], ready: [], snoozed: [], history: [], doing: [], doneToday: [], count: 1};
  const posts = [];
  let answer;
  const needs = await open('needs.html', (path, body) => {
    if (path === '/api/needs') return lists;
    posts.push([path, body]);
    if (path === '/needs/once') return answer();
    if (path === '/needs/answer') Object.assign(lists, {open: [], count: 0, doing: [{...item('a'), answer: {choice: 'Yes'}, stand: {state: 'lead', says: 'The lead has it', hold: {until: Date.now() + 48_500, submission: body.submission}}}]});
    return {};
  });
  const accept = () => needs.$('open').all('button').find(b => b.textContent === 'Accept').onclick();
  answer = () => { throw new Error('no net'); };
  accept();
  assert.equal(needs.$('open').children.length, 0, 'gone in the same moment');
  await settle();
  assert.deepEqual([needs.$('open').children.length, needs.$('toast').textContent, needs.$('undo').hidden], [1, 'Your answer was not sent. The question is back on the list.', true]);
  answer = () => ({once: 'v1'});
  accept();
  await settle();
  const sent = posts.at(-1)[1];
  assert.deepEqual([posts.map(([path]) => path), sent.once, sent.choice, sent.submission === lists.doing[0].stand.hold.submission], [['/needs/once', '/needs/once', '/needs/answer'], 'v1', 'Yes', true]);
  assert.match(needs.$('doing').all('p')[1].textContent, /^Starts in 0:4[78] · Walnut$/);
  await needs.$('doing').all('button').find(b => b.textContent === 'Undo').onclick();
  assert.deepEqual(posts.at(-1), ['/needs/undo', {submission: sent.submission, id: 'a'}]);
});

test('Needs: on the days off one tap puts a thing or its whole project off, and both can be undone', async () => {
  const work = [{project: 'ORB', label: 'Monday', direct: true, until: '2099-01-05T16:00:00.000Z', open: 2}];
  const lists = {open: [item('a', {project: 'ORB', work: 'ORB'}), item('b', {project: 'Walnut'})], ready: [], snoozed: [], history: [], count: 2, work, putOff: []};
  const posts = [];
  const needs = await open('needs.html', (path, body) => {
    if (path === '/api/needs') return lists;
    posts.push([path, body.until && new Date(body.until).toISOString()]);
    return {said: 'Until Monday'};
  });
  const [a, b] = needs.$('open').children.map(c => c.all('button').map(n => n.textContent));
  assert.ok(a.includes('Monday') && a.includes('All ORB until Monday'));
  assert.ok(!b.includes('Monday') && b.includes('Next week'));
  await needs.$('open').all('button').find(n => n.textContent === 'Monday').onclick();
  assert.deepEqual([needs.$('undo').hidden, needs.$('undo-text').textContent], [false, 'Until Monday']);
  await needs.$('days-off').all('button')[0].onclick();
  assert.deepEqual(posts, [['/needs/snooze', work[0].until], ['/needs/put-off', work[0].until]]);

  lists.open = [];
  lists.snoozed = [{...item('a', {project: 'ORB'}), snoozedUntil: 1, heldBy: 'ORB'}];
  lists.putOff = [{project: 'ORB', things: 1, day: 'Monday', until: 1}];
  await needs.poll();
  assert.equal(needs.$('put-off').all('summary')[0].textContent, '1 ORB thing waits until Monday');
  assert.equal(needs.$('snoozed-box').hidden, true);
});

test('Todos: the field to add one keeps the keyboard through a refresh, and its words outlive a reload', async () => {
  const list = {area: 'Walnut', addTo: 'Now', items: [], repos: [], changedAt: 1};
  const answers = path => ({'/api/todos': [list], '/api/work': {chats: [], copies: []}, '/api/tasks': {}})[path] ?? {};
  const stored = storage();
  stored.tab = 'todos';
  const page = await open('index.html', answers, stored);
  const [field] = page.$('main').all('input');
  type(field, 'buy more treats');

  list.changedAt = 2;
  await page.$('refresh').onclick();
  await settle();
  assert.equal(page.document.activeElement, field);
  assert.equal(field.value, 'buy more treats');

  const reloaded = await open('index.html', answers, stored);
  assert.equal(reloaded.$('main').all('input')[0].value, 'buy more treats');
});
