import {firstOpen} from './memory-read.mjs';
import {isSure} from './memory.mjs';
import {readTopics, topicTree} from './memory-topics.mjs';
import {createFit} from './recall.mjs';
import {isOwnersName} from './memory-store.mjs';
import {plain, subjectOf} from './names.mjs';
import {momentOf} from './when.mjs';

/** The memory as plain data, for the page the owner looks at. A private fact comes without its words until they ask for that one. */

const MOST = 200;
const WORDS = 12;
/** Whoever looks at the page is "you" there. */
const speaker = name => (name && isOwnersName(plain(name)) ? 'you' : name ?? null);
const short = text => {
  const words = text.split(' ');
  return words.length > WORDS ? `${words.slice(0, WORDS).join(' ').replace(/[,;:.]$/, '')}…` : text;
};

export const createMemoryView = ({memory, recall, topics = readTopics, now = Date.now}) => {
  const shape = async (store, f) => {
    const locked = Boolean(f.private) && !f.text;
    const [then, before] = await Promise.all([f.over_by ? store.fact(f.over_by) : null, store.replacedBy(f.id)]);
    const plain = text => said(store, text) || text;
    return {
      id: f.id, at: f.at, until: f.over_at ?? null, learned: f.learned, type: f.type, state: f.state ?? null,
      by: locked ? null : speaker(f.by), to: locked ? null : f.toward ?? null, place: f.place, sure: isSure(f), doubt: locked || !f.doubt ? null : f.doubt.replace(/^([\s\S]*)( \(\d{4}-\d{2}-\d{2}\))$/, (all, text, day) => plain(text) + day), text: locked ? null : plain(f.text), url: locked ? null : f.url ?? null,
      ended: f.over_how ?? null, then: then?.text ? plain(then.text) : null, before: before.filter(b => b.text).map(b => plain(b.text)), private: f.private ?? null,
    };
  };
  /** Nothing but ids of commits and the like: it stays in the memory and off their page. */
  const forMakers = (store, f) => Boolean(f.text) && store.toHim(f.text) === '';
  const shapes = (store, facts) => Promise.all(facts.map(f => shape(store, f)));
  /** As it is said to them, where that is written already. */
  const said = (store, text) => (text ? store.toHim(text) ?? text : text);
  const brief = async (store, p) => {
    const [last] = (await store.factsOf(p.id, {until: now() + 1, current: true, most: 1}));
    const open = await store.openOf(p.id, {most: 1000});
    const first = firstOpen(open.filter(f => !forMakers(store, f)));
    return {id: p.id, kind: p.kind, name: p.name, aka: p.aka, line: said(store, p.now || p.who || ''), lastAt: last?.at ?? null, open: open.length, openFirst: first ? short(said(store, first.text)) : null, private: store.privateOf(p.id).reduce((n, s) => n + s.n, 0)};
  };
  const KINDS = {person: ['person'], goal: ['goal'], topic: ['topic', 'event', 'project']};

  return {
    /** What was heard of lately and most comes first. */
    list: async ({kind, find} = {}) => {
      const store = memory.store();
      if (kind && !KINDS[kind]) throw new Error('"kind" is person, topic or goal');
      const weight = store.lately();
      const pages = find?.trim() ? store.pagesNamed(find).map(p => store.page(p.id)) : store.pages().sort((a, b) => (weight.get(b.id) ?? 0) - (weight.get(a.id) ?? 0));
      return Promise.all(pages.filter(p => !kind || KINDS[kind].includes(p.kind)).slice(0, MOST).map(p => brief(store, p)));
    },
    /**
     * The topics by project and group: [{name, id, groups: [{name, pages, smaller}]}], each page as in `list`, with `facts`. One of
     * two projects stands under both. `smaller` are those with hardly anything on them.
     */
    topics: () => topicTree(memory.store(), p => brief(memory.store(), p), topics()),
    /** The projects and groups a page can be put into. */
    groups: async () => topics().map(({name, groups}) => ({name, groups})),
    /** The owner puts a page somewhere: `places` is [{project, group}], one or two. It stays there. */
    move: async ({id, places: wanted} = {}) => {
      const store = memory.store();
      if (!store.page(id)) throw new Error('There is no such page');
      if (!Array.isArray(wanted) || !wanted.length || wanted.length > 2 || !wanted.every(w => topics().some(t => t.name === w.project && t.groups.includes(w.group)))) throw new Error('Give one or two "places", each with a project and one of its groups');
      store.place(id, wanted.map(w => ({project: w.project, part: w.group})), {own: true});
      return {id, places: wanted};
    },
    /** Two pages that are one thing: `id` goes into `into`, and its name stays as another name. `joined` lists it, `split` undoes it. */
    join: async ({id, into} = {}) => {
      const store = memory.store();
      const both = [store.page(id), store.page(into)];
      if (!both.every(Boolean) || id === into) throw new Error('Give two pages');
      if ((both[0].kind === 'person') !== (both[1].kind === 'person') || both[0].kind === 'project') throw new Error('These two cannot be one page');
      return {joined: store.merge(id, into, {own: true}), into};
    },
    joined: async () => memory.store().joins(),
    split: async ({joined} = {}) => {
      const done = memory.store().split(joined);
      if (!done) throw new Error('That was undone already, or the page is gone');
      return done;
    },
    /** `on`: how it was that day. `since` and `until`: only that time. `project`: opened from there, so what belongs to it comes first. */
    page: async ({id, since, until, on, project} = {}) => {
      const store = memory.store();
      const page = store.page(id);
      if (!page) throw new Error('There is no such page');
      const time = {...(since !== undefined && {since: momentOf(since, {now: now()})}), ...(until !== undefined && {until: momentOf(until, {now: now()})}), ...(on !== undefined && {on: momentOf(on, {end: true, now: now()})})};
      const every = (await store.factsOf(id, {...time, most: 100_000})).reverse();
      const all = every.filter(f => !forMakers(store, f));
      const open = on === undefined ? (await store.openOf(id, {most: MOST})).filter(f => !forMakers(store, f)) : [];
      const waiting = new Set(open.map(f => f.id));
      // As it was then, nothing of it was over yet.
      const [over, still] = on === undefined ? [all.filter(f => f.over_at), all.filter(f => !f.over_at && !waiting.has(f.id))] : [[], all];
      const belongs = store.projectsOn(id);
      const mine = f => Number(Boolean(project) && (belongs.get(f.id) ?? []).includes(project));
      const first = facts => (project ? facts.toSorted((a, b) => mine(b) - mine(a)) : facts);
      const out = async facts => (await shapes(store, first(facts).slice(0, MOST))).map(f => ({...f, projects: belongs.get(f.id) ?? []}));
      return {
        id, kind: page.kind, name: page.name, places: (store.places().get(id) ?? []).map(p => ({project: p.project, group: p.part, byOwner: Boolean(p.by_own)})),
        goesWith: store.goesWith(id).map(({id: other, name, kind, shared, open: waiting}) => ({id: other, name, kind, shared, open: waiting})), aka: page.aka, who: said(store, page.who), now: on === undefined ? said(store, page.now) : '', more: page.more,
        open: await out(open), over: await out(over), facts: await out(still), total: all.length, leftOut: every.length - all.length, months: store.months(id),
      };
    },
    /** What is on this Mac; mail and Slack are not asked, as that takes long. */
    search: async ({text} = {}) => {
      if (!text?.trim()) throw new Error('Give the "text"');
      const store = memory.store();
      const subject = subjectOf(text);
      const fits = createFit(subject.map(w => [w]));
      const found = store.pagesNamed(text).slice(0, 8).map(p => store.page(p.id));
      const [facts, {hits}] = await Promise.all([
        subject.length ? store.search(subject.map(w => [w]), {most: 200}) : [], recall.look(subject.join(' ')),
      ]);
      const shown = facts.filter(f => fits(`${f.text ?? ''} ${f.excerpt ?? ''}`)).slice(0, 40);
      return {
        pages: await Promise.all(found.map(p => brief(store, p))), facts: await shapes(store, shown),
        hits: hits.map(({kind, at, where, text: words}) => ({kind, at: at ?? null, where, text: words})), nothing: !found.length && !shown.length && !hits.length,
      };
    },
    /** One private fact, after the owner showed that it is them. */
    reveal: async ({fact} = {}) => {
      const f = await memory.store().fact(fact, {open: true});
      if (!f) throw new Error('There is no such fact');
      return {id: f.id, text: f.text, by: speaker(f.by), to: f.toward ?? null, url: f.url ?? null};
    },
  };
};
