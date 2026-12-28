import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {copyFile, mkdir, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {extname, join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {allLeads, covers, isMain, leadForProject, MAIN, outside} from './lead.mjs';
import {maskOnce} from './mask.mjs';
import {subjectOf} from './names.mjs';
import {bare, cut, flat, MISC, safe, sentence} from './requests.mjs';
import {ONLY, withoutFiles} from './sent-along.mjs';
import {expand, OWNER} from './util.mjs';
import {LEAST} from './way.mjs';

/**
 * Ideas: what nobody has decided yet, the lead's and the owner's. Each is a small document that grows with the talk about it. A yes
 * makes one request for each project, and from then on the request says how far it is. Nothing is ever deleted: a no and a later fold
 * away and can come back, and every older version of a document can be opened.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
/** For all projects, or for the way of working. */
export const ALL = 'All';
export const STAGES = {new: 'New', talking: 'Being talked about', yes: 'You said go', trying: 'Being built', live: 'Done', later: 'Later', no: 'Not doing'};
/** How much of its way an idea has behind it: spark, talk, yes, being built, out. */
const STEP = {new: 0, talking: 1, yes: 2, trying: 3, live: 4};
const OPEN = new Set(['new', 'talking']);
const AGREED = new Set(['yes', 'trying', 'live']);
const SIZES = ['small', 'medium', 'big'];
/** The parts of the document, in the order they are read. */
export const SECTIONS = {why: 'Why', how: 'How it would work', looks: 'How it looks', exists: 'What is there already', numbers: 'Numbers and sources', questions: 'Open questions', try: 'The smallest try', risks: 'What could go wrong'};
/** What makes a version of the document. */
const DOCUMENT = ['title', 'brief', 'cover', 'sections', 'step', 'size', 'promise', 'position', 'evidence', 'decided'];
const CALLED = {title: 'the title', brief: 'the brief', cover: 'the drawing on the card', step: 'the first step', size: 'the size', promise: 'what it should change', position: 'where the lead stands', evidence: 'the sources'};
/** What one idea is to another, and what the other is to it. */
export const LINKS = {grew: ['Grew out of', 'Led to'], part: ['Part of', 'Made up of'], strengthens: ['Strengthens', 'Stronger with'], competes: ['Competes with', 'Competes with']};
/** The lead says what it thinks, for or against, however much the owner likes it. */
export const STANDS = {for: 'For', against: 'Against', differently: 'Yes, but differently'};
/** So long the lead has to say what they see first after a Go. */
const PLAN_WITHIN = 10 * MINUTE;
const SURE = {low: 'not very sure', fairly: 'fairly sure', very: 'very sure'};
/** Offered after a choice, for one tap that nobody has to make. */
export const REASONS = {
  yes: ['It helps people', 'A quick win', 'I have wanted this', 'It brings people in'],
  no: ['Too much work', 'It does not fit us', 'Nobody needs it', 'It costs too much'],
  later: ['Too much going on', 'Something else comes first', 'Too early for it'],
};
/** So many of the lead's own may wait for the owner at once: what they can look through in one go. */
const OWN_WAITING = 5;
const FIRST_FILL = 8;
const LIMITS = {title: 90, brief: 600, step: 200, promise: 300, section: 4000, drawing: 14_000, words: 4000, why: 300, changed: 200, learned: 1500};
/** A choice can be taken back for nearly a minute, and only then the lead hears of it. */
const HOLD = MINUTE;
/** The other taps: long enough for a slip, short enough for somebody who waits for an answer. */
const BRIEF = 15 * SECOND;
const PATIENT = new Set(['yes', 'later', 'no', 'done', 'back', 'love']);
/** Words this short stand in many places by chance, so they are looked for in the idea they are about alone. */
const TELLING = 12;
/** What is written goes out once they have paused. */
const SETTLES = 6 * SECOND;
/** Words of theirs that nobody answered are brought up once more. */
const ANSWER_WITHIN = 30 * MINUTE;
const TALK_TOLD = 8;
/** So long after it went live there are numbers that say whether it kept its promise. */
const MEASURE_AFTER = 14 * DAY;
/** An objection that was overruled is looked at again after this long, unless a day was named. */
const LOOK_BACK_AFTER = 60 * DAY;

/** Names a file, so it may hold nothing else. */
const ID = /^i-[0-9a-f]{6}$/;
const newId = kind => `${kind}-${randomUUID().replaceAll('-', '').slice(0, 6)}`;
const day = at => new Date(at).toLocaleDateString('en-US', {month: 'short', day: 'numeric'});
const list = words => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words.join(''));

const line = (value, name, most) => {
  const text = flat(value);
  if (text.length > most) throw new Error(`Keep "${name}" under ${most} characters`);
  if (safe(text) !== text) throw new Error(`Leave codes and passwords out of "${name}"`);
  return text;
};

const SHAPES = new Set('svg g defs title desc path rect circle ellipse line polyline polygon text tspan marker linearGradient radialGradient stop clipPath mask pattern'.split(' '));
const UNSAFE = /[^\w-]on\w+\s*=|href\s*=|style\s*=|url\(\s*['"]?\s*(?!#)|<[!?]/i;
/** A drawing Tern makes itself, in the reader's own colors. */
const drawing = (kind, body) => {
  if (body.length > LIMITS.drawing) throw new Error(`Keep a drawing under ${LIMITS.drawing} characters`);
  if (maskOnce(body) !== body) throw new Error('Leave codes and passwords out of a drawing');
  if (kind !== 'svg') return;
  if (!/^\s*<svg\b[^>]*\bviewBox=/i.test(body)) throw new Error('An svg begins with <svg viewBox="…">');
  if (UNSAFE.test(body) || [...body.matchAll(/<\/?\s*([^\s/>]*)/g)].some(([, tag]) => !SHAPES.has(tag))) throw new Error('An svg holds only shapes and text: no style, picture, link or script');
};
const FENCE = /^```([\w-]*)[^\S\n]*\n([\s\S]*?)^```[^\S\n]*$/gm;
const markdown = (value, name) => {
  const text = String(value ?? '').trim();
  const prose = text.replace(FENCE, (_, kind, body) => {
    drawing(kind, body);
    return '';
  });
  if (prose.includes('```')) throw new Error(`A drawing in "${name}" is not closed: \`\`\` stands alone on its last line`);
  if (/!\[|<[a-z!/]/i.test(prose)) throw new Error(`"${name}" is simple Markdown without HTML and pictures. A picture goes into "files" with its "section"`);
  if (prose.length > LIMITS.section) throw new Error(`Keep "${name}" under ${LIMITS.section} characters`);
  if (maskOnce(prose) !== prose) throw new Error(`Leave codes and passwords out of "${name}"`);
  return text;
};
const cover = value => {
  const text = String(value ?? '').trim();
  if (!/^```(?:mermaid|svg)\n[\s\S]+\n```$/.test(text) || text.match(FENCE)?.length !== 1) throw new Error('"cover" is one ```mermaid or ```svg drawing');
  return markdown(text, 'cover');
};
const link = value => {
  if (!/^https:\/\/\S+$/.test(value)) throw new Error('A "link" begins with https://');
  return value;
};

const singular = word => (word.length > 3 ? word.replace(/s$/, '') : word);
const subject = text => new Set(subjectOf(text).map(singular));
/** Whether two titles speak of the same thing: the words of the shorter one are nearly all in the other. */
export const sameIdea = (a, b) => {
  const [x, y] = [subject(a), subject(b)].sort((p, q) => p.size - q.size);
  if (!x.size) return flat(a).toLowerCase() === flat(b).toLowerCase();
  const both = [...x].filter(w => y.has(w)).length;
  return x.size === 1 ? y.size === 1 && both === 1 : both / x.size >= 0.8 && both / y.size >= 0.5;
};

const position = value => {
  if (!Object.hasOwn(STANDS, value?.stand ?? '')) throw new Error(`"position" says where you stand: {"stand":"${Object.keys(STANDS).join('|')}","sure":"${Object.keys(SURE).join('|')}","why","against":"the strongest argument against it","change":"what would change your mind"}. Say what you really think, also when it is not what they hope for`);
  if (!Object.hasOwn(SURE, value.sure ?? '')) throw new Error(`"sure" is one of: ${Object.keys(SURE).join(', ')}`);
  const [why, against, change] = ['why', 'against', 'change'].map(k => line(value[k], k, LIMITS.why));
  if (!why || !against || !change) throw new Error('A "position" has "why", "against" (the strongest argument against it) and "change" (what would change your mind)');
  return {stand: value.stand, sure: value.sure, why, against, change};
};
const inWords = p => `${STANDS[p.stand]}, ${SURE[p.sure]}. ${sentence(p.why)} The strongest argument against it: ${sentence(p.against)} What would change my mind: ${sentence(p.change)}`;
/** Whether both see it the same way. "Yes, but differently" is no plain yes. */
const agree = idea => !idea.position || !idea.his || idea.position.stand === idea.his.stand;
const choiceOf = idea => idea.choices.at(-1);
/** What they gave their Go to has nobody's word yet on what they see first, and when. */
const unplanned = idea => AGREED.has(idea.stage) && Boolean(idea.covers) && !idea.plan && !idea.liveAt;
/** They said no, as against the lead taking back what it had proposed. */
const refused = idea => idea.stage === 'no' && choiceOf(idea)?.to === 'no';

/** Their last words that nobody has answered, or undefined. */
const unanswered = idea => (idea.asks ? idea.talk.find(t => t.at === idea.asks) ?? {at: idea.asks} : undefined);

/**
 * `lead` hands words over as in needs.mjs: `send(text, {lead})` and `check(where)`. `said` finds the owner's own words in a chat.
 * `requests` makes one for a project (`make`, the same again gives the same) and says how those of ideas stand (`stand`). `levelOf` is
 * how far a project goes without asking, and `files` keeps pictures and films (see shows.mjs). `subjects` is where a big one goes on
 * after a Go, when they are `on`: `make(title)` gives its key, `said(key)` what was said there, and `answered(key, text)` hears of an answer given here.
 */
export const createIdeas = ({folder, lead, projects, leads = allLeads, said, requests, levelOf = async () => 'ask', files, subjects, now = Date.now}) => {
  const file = join(folder, 'ideas.json');
  const before = join(folder, 'ideas.last.json');
  const documents = join(folder, 'ideas');
  const leadFor = project => leadForProject(project, leads());
  const documentFile = id => join(documents, `${id}.md`);

  const read = async () => {
    const sound = value => {
      if (value && (!value.ideas || typeof value.ideas !== 'object' || !Array.isArray(value.outbox))) throw new SyntaxError('It holds no ideas');
      return value;
    };
    try {
      return sound(await readJsonFile(file, null)) ?? sound(await readJsonFile(before, null)) ?? {ideas: {}, outbox: []};
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // `huskyline health` names it from now on.
      await rename(file, `${file}.damaged-${now()}`).catch(() => {});
      console.error(`Ideas: the file was damaged (${error.message}); the copy from the change before was taken`);
      return (await readJsonFile(before, null).catch(() => null)) ?? {ideas: {}, outbox: []};
    }
  };
  let queue = Promise.resolve();
  /** One change after another, written whole or not at all, with the documents of what changed. */
  const change = work => {
    const next = queue.then(async () => {
      const data = await read();
      const [text, was] = [JSON.stringify(data), new Map(Object.values(data.ideas).map(i => [i.id, JSON.stringify(i)]))];
      const result = await work(data);
      if (JSON.stringify(data) === text) return result;
      await mkdir(documents, {recursive: true, mode: 0o700});
      if (was.size) await writePrivate(before, JSON.parse(text));
      await writePrivate(file, data);
      for (const idea of Object.values(data.ideas)) if (JSON.stringify(idea) !== was.get(idea.id)) await writeFile(documentFile(idea.id), documentOf(idea, data), {mode: 0o600});
      return result;
    });
    queue = next.catch(() => {});
    return next;
  };
  /** Read in turn with the changes, without the comparing a change needs: all pages ask this way. */
  const snapshot = () => {
    const next = queue.then(read);
    queue = next.catch(() => {});
    return next;
  };

  const find = (data, id) => {
    const idea = Object.hasOwn(data.ideas, id ?? '') ? data.ideas[id] : undefined;
    if (!idea) throw new Error(`There is no idea ${id}. \`huskyline ideas\` lists them`);
    return idea;
  };
  const sees = (asker, idea) => !asker || isMain(asker) || idea.projects.some(p => covers(asker, p));
  const theirs = (data, id, asker) => {
    const idea = find(data, id);
    if (!sees(asker, idea)) throw new Error(outside(asker, `${idea.id} (${idea.projects.join(', ') || 'no project yet'})`));
    return idea;
  };
  const projectsOf = value => {
    const names = [value ?? []].flat().map(flat).filter(Boolean);
    if (names.some(n => /^all(?: projects)?$/i.test(n))) return [ALL];
    const known = projects();
    return [...new Set(names.map(n => {
      const found = known.find(k => k.toLowerCase() === n.toLowerCase());
      if (!found) throw new Error(`"projects" are of: ${known.join(', ')}, or "${ALL}"`);
      return found;
    }))];
  };
  const within = (asker, names) => {
    const other = !isMain(asker) && (names.length ? names.find(p => !covers(asker, p)) : 'What is in no project');
    if (other) throw new Error(outside(asker, `"${other}"`));
    return names;
  };

  /** What changed, for the line on top of the document. */
  const note = (idea, by, what) => {
    idea.changes.push({id: newId('c'), at: now(), by, what});
    idea.at = now();
  };
  const stage = (idea, to) => {
    if (idea.stage === to) return;
    idea.stage = to;
    idea.stageAt = now();
  };
  const speak = (idea, entry) => {
    const one = {id: newId('t'), at: now(), ...entry};
    // Two in one moment stay in their order, and each can be named.
    if (idea.talk.at(-1)?.at >= one.at) one.at = idea.talk.at(-1).at + 1;
    idea.talk.push(one);
    if (idea.stage === 'new') stage(idea, 'talking');
    return one;
  };
  const answered = idea => {
    delete idea.asks;
    delete idea.reminded;
  };

  /** What it is tied to has to be looked at again: what is new here may change what holds there. */
  const moved = idea => (idea.movedAt = now());
  const ties = (idea, data, asker) => Object.values(data.ideas).flatMap(o => [
    ...o.links.filter(l => o === idea || l.to === idea.id).map(l => (o === idea ? {id: l.to, kind: l.kind, says: LINKS[l.kind][0], why: l.why} : {id: o.id, kind: l.kind, says: LINKS[l.kind][1], why: l.why, from: true})),
  ]).filter((l, n, all) => data.ideas[l.id] && !data.ideas[l.id].into && sees(asker, data.ideas[l.id]) && !(l.from && all.some(o => !o.from && o.id === l.id && o.kind === l.kind)));
  /** The linked ideas that moved since somebody last said here what that means. */
  const toCheck = (idea, data, asker) => ties(idea, data, asker).filter(l => (data.ideas[l.id].movedAt ?? 0) > (idea.checked?.[l.id] ?? idea.made)).map(l => ({id: l.id, title: data.ideas[l.id].title}));

  const documentParts = idea => structuredClone(Object.fromEntries(DOCUMENT.filter(k => idea[k] !== undefined).map(k => [k, idea[k]])));
  /** Writes into the document. The version before it is kept. */
  const write = async (idea, given, by, kept) => {
    const next = {...documentParts(idea)};
    if (given.title !== undefined) {
      next.title = line(given.title, 'title', LIMITS.title);
      if (!next.title) throw new Error('Say in "title" what it is, in a few plain words');
    }
    if (given.brief !== undefined) next.brief = line(given.brief, 'brief', LIMITS.brief);
    if (given.step !== undefined) next.step = line(given.step, 'step', LIMITS.step) || undefined;
    if (given.size !== undefined && !SIZES.includes(given.size)) throw new Error(`"size" is one of: ${SIZES.join(', ')}`);
    if (given.size !== undefined) next.size = given.size;
    if (given.promise !== undefined) next.promise = line(given.promise, 'promise', LIMITS.promise) || undefined;
    if (given.position !== undefined) next.position = position(given.position);
    if (given.cover !== undefined) next.cover = given.cover === '' ? undefined : cover(given.cover);
    const parts = [];
    if (given.sections !== undefined) {
      next.sections = {...next.sections};
      for (const [key, value] of Object.entries(given.sections)) {
        if (!Object.hasOwn(SECTIONS, key)) throw new Error(`"sections" are: ${Object.keys(SECTIONS).join(', ')}`);
        const text = markdown(value, key);
        if (text === (next.sections[key] ?? '')) continue;
        parts.push(SECTIONS[key]);
        if (text) next.sections[key] = text;
        else delete next.sections[key];
      }
    }
    if (given.evidence !== undefined) next.evidence = [given.evidence].flat().map(e => ({text: line(e.text, 'evidence', 200), ...(e.link && {link: link(e.link)})}));
    if (kept?.length) next.decided = [...(next.decided ?? []), ...kept];
    if (JSON.stringify(next) === JSON.stringify(documentParts(idea))) return false;
    const others = Object.keys(CALLED).filter(k => JSON.stringify(next[k]) !== JSON.stringify(idea[k])).map(k => CALLED[k]);
    const what = given.changed !== undefined ? line(given.changed, 'changed', LIMITS.changed) : sentence([parts.length && `Written: ${list(parts)}`, others.length && `New: ${list(others)}`, kept?.length && `Decided: ${list(kept.map(d => d.text))}`].filter(Boolean).join('. '));
    if (idea.brief || idea.sections || idea.cover) idea.versions.push({n: idea.versions.length + 1, at: idea.writtenAt ?? idea.made, ...documentParts(idea)});
    for (const key of DOCUMENT) {
      if (next[key] === undefined) delete idea[key];
      else idea[key] = next[key];
    }
    idea.writtenAt = now();
    note(idea, by, what);
    moved(idea);
    return true;
  };

  /** Their words, found in the chat where they typed them. */
  /** Their words as they stand on the page, in the newest place. A tap is no sentence of theirs. */
  const onPage = (ideas, {message, words: given}) => {
    const wanted = message === undefined && bare(given);
    const there = wanted && ideas.flatMap(idea => [...idea.words, ...idea.talk.filter(t => t.by === 'owner' && !t.tap)].map(w => ({...w, idea}))).sort((a, b) => b.at - a.at).find(w => bare(w.text).includes(wanted));
    return there ? {text: safe(flat(given)), at: there.at, idea: there.idea} : undefined;
  };
  /** The same for something new: their words on any idea this lead sees, else in the chat. */
  const wordsAnywhere = async (given, asker, from) => {
    if (given.words === undefined) return theirWords(given, asker, from);
    const {ideas} = await snapshot();
    const own = given.id !== undefined && Object.hasOwn(ideas, given.id) && sees(asker, ideas[given.id]) ? onPage([ideas[given.id]], given) : undefined;
    return own ?? (bare(given.words).length >= TELLING ? onPage(Object.values(ideas).filter(i => sees(asker, i)), given) : undefined) ?? theirWords(given, asker, from);
  };
  const theirWords = async ({message, words}, asker, from) => (message === undefined && words === undefined ? null : said({message, words}, asker, from));
  const kindOfFile = show => ({id: show.id, ...show.files[0]});
  const keep = async (idea, given, by) => {
    for (const one of [given ?? []].flat()) {
      const {file: path, label, section} = typeof one === 'string' ? {file: one} : one;
      if (section !== undefined && !Object.hasOwn(SECTIONS, section)) throw new Error(`"section" is one of: ${Object.keys(SECTIONS).join(', ')}`);
      const title = line(label, 'label', 60) || idea.title;
      const {id} = await files.show({file: path, title});
      idea.files.push({id, label: title, by, at: now(), ...(section && {section})});
      note(idea, by, `${by === 'lead' ? 'New' : 'Added'}: ${title}.`);
    }
  };
  const fitting = given => [given ?? []].flat().map(f => ({project: projectsOf(f.project)[0], why: line(f.why, 'why', LIMITS.why)}));

  const blank = ({title, projects: names, by, words = []}) => ({
    id: newId('i'), title, projects: names, by, words, made: now(), at: now(), stage: 'new', stageAt: now(), talk: [], changes: [], versions: [], files: [], fits: [], requests: [], links: [], choices: [],
  });
  /** What was joined to another is found there. */
  const goesOnIn = (data, idea) => (idea?.into ? goesOnIn(data, data.ideas[idea.into]) : idea);
  const twin = (data, title) => goesOnIn(data, Object.values(data.ideas).find(i => sameIdea(i.title, title) || i.words.some(w => sameIdea(w.text.slice(0, 200), title))));
  /** For all projects or for none yet, so the lead says where it begins. */
  const anywhere = idea => !idea.projects.length || idea.projects.includes(ALL);
  const both = (one, other) => ([one, other].some(l => l.includes(ALL)) ? [ALL] : [...new Set([...one, ...other])]);

  const tellLead = (data, idea, kind, {after = SETTLES, talk} = {}) => {
    const entry = {n: randomUUID(), idea: idea.id, kind, at: now(), after: now() + after, ...(talk && {talk})};
    data.outbox.push(entry);
    return entry;
  };
  /** Words of theirs that want an answer. */
  const ask = (data, idea, kind, entry, {after} = {}) => {
    const one = speak(idea, {by: 'owner', ...entry});
    idea.asks ??= one.at;
    delete idea.back;
    delete idea.answeredNo;
    return tellLead(data, idea, kind, {after, talk: one.id});
  };

  /** A yes that was taken back in time makes nothing. */
  const noYes = (data, idea) => (data.outbox = data.outbox.filter(e => !(e.idea === idea.id && e.kind === 'yes' && !e.requests)));
  /** For how long the last tap can still be taken back, in milliseconds: until shortly before somebody is told. */
  const undoFor = (idea, data) => {
    const entry = idea.undo && data.outbox.find(e => e.n === idea.undo.entry && !e.sent && !e.requests);
    return entry ? Math.max(0, entry.after - SECOND - now()) : 0;
  };
  /** The lead's "Is this your Go?" as long as it stands: they wrote nothing since, and have not decided. */
  const askedNow = idea => {
    const at = idea.talk.findLastIndex(t => t.askGo);
    return at >= 0 && OPEN.has(idea.stage) && !idea.talk.slice(at).some(t => t.by === 'owner') ? idea.talk[at] : undefined;
  };
  /** They decided. If the lead sees it otherwise, its objection stays, with a day to look at how it turned out. */
  const choose = (idea, to, {why, words: typed} = {}) => {
    idea.choices.push({at: now(), to, ...(why && {why: cut(flat(why), LIMITS.why)})});
    moved(idea);
    // A yes is to what stood there then.
    if (to === 'yes') {
      delete idea.plan;
      delete idea.planAsked;
    }
    if (to === 'yes') idea.covers = {at: now(), ...(idea.step && {step: idea.step}), decided: (idea.decided ?? []).map(d => d.text)};
    if (['later', 'done'].includes(to)) return;
    idea.his = {stand: to === 'yes' ? 'for' : 'against', at: now(), ...(typed && {words: typed})};
    if (!agree(idea) && !idea.objections?.some(o => !o.turnedOut)) (idea.objections ??= []).push({at: now(), decided: to, ...idea.position, look: now() + LOOK_BACK_AFTER});
  };
  const comeBack = (idea, why) => {
    stage(idea, idea.talk.length || idea.changes.length > 1 ? 'talking' : 'new');
    moved(idea);
    delete idea.later;
    delete idea.answeredNo;
    note(idea, 'owner', why);
  };

  const level = {
    ask: p => `${p}: build and test it. Before anything goes live there, ask for their yes in this chat.`,
    prepare: p => `${p}: build and test it. Nothing of it leaves this Mac.`,
    trust: p => `${p}: it may go live as this project's level allows.`,
  };
  const PERMITS = `They permit building and trying only. What goes live where a project asks first, money, a message to a person, production data and deleting something still need ${OWNER}'s words in this chat.`;

  /** Where it stands. What its requests say counts more than what was written down by hand. */
  const standing = (idea, rows) => {
    const own = rows.filter(r => idea.requests.some(q => q.id === r.id));
    if (!AGREED.has(idea.stage) || !own.length) return {stage: idea.stage, requests: own};
    const at = r => (r.state === 'not' ? 'no' : r.over ? 'live' : r.state === 'waiting' ? 'yes' : 'trying');
    const all = own.map(at);
    const going = all.filter(s => s !== 'no');
    const now_ = !going.length ? 'no' : going.every(s => s === 'live') ? 'live' : going.some(s => s !== 'yes') ? 'trying' : 'yes';
    return {stage: now_, requests: own, over: now_ === 'live' && !own.some(r => r.live)};
  };
  const labelOf = (stand, idea) => {
    if (['trying', 'live'].includes(stand.stage)) {
      // With code, how far that is says it, and the least far counts.
      const its = stand.requests.filter(r => r.state !== 'not');
      if (its.some(r => r.state === 'built' && !r.live)) return STAGES.trying;
      const least = its.filter(r => r.way).sort((a, b) => LEAST.indexOf(a.way.key) - LEAST.indexOf(b.way.key))[0];
      if (least && (stand.stage === 'live' || its.every(r => r.way || r.over))) return least.way.label;
    }
    if (stand.stage === 'later') return idea.later?.until ? `Later, from ${day(idea.later.until)}` : idea.later?.when ? `Later: ${idea.later.when}` : 'Later';
    if (stand.stage === 'talking' && idea.asks) return 'The lead is on it';
    return STAGES[stand.stage];
  };
  const coversIn = c => c && [c.step ? `The first step: ${sentence(c.step)}` : 'A first small try.', ...(c.decided.length ? [`Decided: ${c.decided.join(' ')}`] : []), 'To build and try, nothing more.'].join(' ');
  /** After their Go: since when, what they see first and when, and what came of each step so far. */
  const goingIn = (stand, idea) => {
    if (!idea.covers || !['yes', 'trying'].includes(stand.stage)) return undefined;
    const clock = new Date(idea.covers.at).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'});
    const same = new Date(idea.covers.at).toDateString() === new Date(now()).toDateString();
    const steps = stand.requests.flatMap(r => r.steps ?? []).map(t => ({text: t.text, done: t.state === 'done', state: t.state === 'done' ? undefined : t.state}));
    const done = steps.filter(t => t.done).length;
    return {
      since: same ? clock : `${day(idea.covers.at)}, ${clock}`, steps, late: unplanned(idea) && now() - idea.covers.at > PLAN_WITHIN,
      first: [steps.length > 1 && done ? `${done} of ${steps.length} done.` : '', idea.plan ? `First: ${idea.plan.first}, ${idea.plan.when}.` : ''].filter(Boolean).join(' ') || undefined,
    };
  };
  const yours = idea => Boolean(askedNow(idea) || (unread(idea) && !(idea.asks && idea.talk.at(-1).by === 'owner')));
  /** Whose turn it is, or what became of it, in a few words. Nothing when nobody waits for anything. */
  const turnOf = (stand, idea) => {
    if (stand.stage === 'no') return undefined;
    if (askedNow(idea)) return 'The lead asks: is this your Go?';
    const going = goingIn(stand, idea);
    if (going) return `Going since ${going.since}. ${going.first ?? 'The lead says soon what you see first'}`;
    // Once they have written since, it is the lead's turn again, read or not.
    if (yours(idea)) return idea.talk.some(t => t.by === 'owner') || idea.by === 'owner' ? 'The lead answered you' : 'The lead added something';
    if (idea.asks) return idea.talk.some(t => t.by === 'owner' && t.at >= idea.asks) ? `Your ${unanswered(idea)?.text?.includes('?') ? 'question' : 'thought'} is being looked into` : 'Your idea is being looked into';
    if (stand.stage === 'yes') return 'You said go. It starts soon';
    if (stand.stage === 'trying') {
      if (labelOf(stand, idea) !== STAGES.trying) return stand.requests.find(r => r.way)?.way.line;
      const steps = stand.requests.flatMap(r => r.steps ?? []);
      return steps.length > 1 ? `Being built: ${steps.filter(s => s.state === 'done').length} of ${steps.length}` : 'Being built';
    }
    if (stand.stage === 'live') {
      const since = Math.max(0, ...stand.requests.map(r => r.since ?? 0)) || idea.stageAt;
      return `${stand.over || !stand.requests.length ? 'Done' : 'Out'} since ${now() - since < 6 * DAY ? new Date(since).toLocaleDateString('en-US', {weekday: 'long'}) : day(since)}`;
    }
    return undefined;
  };
  /** What stands under the way of an idea: the request's own sentence, where it says more than the stage. */
  const lineOf = (stand, idea) => {
    if (stand.stage === 'no') return choiceOf(idea)?.why ?? stand.requests.find(r => r.line)?.line ?? '';
    const said_ = stand.requests.filter(r => r.line);
    return said_.length > 1 ? said_.map(r => `${r.project}: ${r.line}`).join(' ') : said_[0]?.line ?? '';
  };

  /** All of it as one text: for the lead, and for whoever builds it. */
  const documentOf = (idea, data) => {
    const names = {owner: OWNER, lead: 'The lead'};
    const about = t => (t.about ? ` (about ${t.about.label})` : '');
    // Whoever builds the one need not learn of another project's.
    const near = id => data?.ideas[id]?.projects.some(p => idea.projects.includes(p));
    const kin = id => (near(id) ? `“${data.ideas[id].title}” (${id}, ${documentFile(id)})` : id);
    const merged = Object.values(data?.ideas ?? {}).filter(i => i.into === idea.id);
    const ties_ = data ? ties(idea, data) : [];
    const goesOn = idea.subject ? subjects.said(idea.subject) : [];
    return `${[
      `# ${idea.title}`,
      `Idea ${idea.id}, ${idea.projects.length ? `for ${idea.projects.map(p => (p === ALL ? 'all projects' : p)).join(' and ')}` : 'in no project yet'}, from ${idea.by === 'owner' ? OWNER : 'the lead'}, ${day(idea.made)}. ${STAGES[idea.stage]}.${idea.size ? ` Size: ${idea.size}.` : ''}`,
      `This is what an idea holds and what was said about it. It permits building and trying only.`,
      ...(idea.subject ? [`It goes on as ${idea.subject}, a place of its own with its own page. What is said there stands at the end of this.`] : []),
      ...(idea.brief ? ['', idea.brief] : []),
      ...(idea.words.length ? ['', `## ${OWNER}'s own words`, ...idea.words.map(w => `> ${w.text.replaceAll('\n', '\n> ')}`)] : []),
      ...(idea.origin ? ['', '## Where it comes from', `It grew out of ${kin(idea.origin.id)}${idea.origin.about ? `, at “${idea.origin.about.label}”` : ''}, on ${day(idea.origin.at)}. That one stays as it is. What had been said there:`, ...idea.origin.talk.map(t => `- ${names[t.by]}: ${t.text.replaceAll('\n', '\n  ')}`)] : []),
      ...(idea.decided?.length ? ['', '## Decided on the way', ...idea.decided.map(d => `- ${d.text} ${OWNER}, ${day(d.at)}: “${d.words}”`)] : []),
      ...(idea.cover ? ['', idea.cover] : []),
      ...Object.keys(SECTIONS).filter(k => idea.sections?.[k]).flatMap(k => ['', `## ${SECTIONS[k]}`, idea.sections[k]]),
      ...(idea.covers ? ['', '## What their Go covers', `${day(idea.covers.at)}: ${coversIn(idea.covers)}`] : []),
      ...(idea.step ? ['', '## The first step', idea.step] : []),
      ...(idea.promise ? ['', '## What it should change', idea.promise] : []),
      ...(idea.outcome ? ['', '## What it did change', `${KEPT[idea.outcome.kept]}. ${idea.outcome.text}`] : []),
      ...(idea.position ? ['', '## Where the lead stands', inWords(idea.position)] : []),
      ...(idea.his && !agree(idea) ? [`${OWNER} sees it otherwise: ${STANDS[idea.his.stand]}.${idea.his.words ? ` “${idea.his.words}”` : ''}${idea.settled ? ` Settled by a ${idea.settled.by}: ${idea.settled.text}` : ''}`] : []),
      ...(idea.objections ?? []).map(o => `- Overruled on ${day(o.at)}: ${inWords(o)}${o.turnedOut ? ` How it turned out: ${o.turnedOut.text}` : ` To be looked at again on ${day(o.look)}.`}`),
      ...(idea.evidence?.length ? ['', '## Sources', ...idea.evidence.map(e => `- ${e.text}${e.link ? `: ${e.link}` : ''}`)] : []),
      ...(idea.files.length ? ['', '## Pictures and films', ...idea.files.map(f => `- ${f.label}: ${join(files?.root ?? '', f.id)}`)] : []),
      ...(idea.fits.length ? ['', '## Would also work for', ...idea.fits.map(f => `- ${f.project}: ${f.why}`)] : []),
      ...(idea.requests.length ? ['', '## Requests', ...idea.requests.map(r => `- ${r.id} (${r.project})`)] : []),
      ...(ties_.length || merged.length ? ['', '## Related ideas', ...ties_.map(l => `- ${l.says} ${kin(l.id)}${l.why ? `: ${l.why}` : ''}`), ...merged.map(i => `- Joined into this: ${kin(i.id)}`)] : []),
      ...(idea.talk.length ? ['', '## The talk', ...idea.talk.map(t => `- ${names[t.by]}, ${day(t.at)}${about(t)}: ${t.text.replaceAll('\n', '\n  ')}`)] : []),
      ...(goesOn.length ? ['', `## Said in ${idea.subject}`, ...goesOn.map(t => `- ${names[t.by]}, ${day(t.at)}: ${t.text.replaceAll('\n', '\n  ')}`)] : []),
    ].join('\n')}\n`;
  };

  const KEPT = {yes: 'It did what it promised', partly: 'It did part of it', no: 'It did not do what it promised', open: 'Not known yet'};

  const HEAD = `Huskyline ideas, from ${OWNER}'s own taps and words on their Ideas page. ${PERMITS}`;
  /** One message for all they did there since the last one: each idea with what was said so far. */
  const wording = async (data, entries, to) => {
    const parts = [];
    const levels = new Map();
    const corrections = entries.filter(e => e.kind === 'correct');
    if (corrections.length) parts.push(['## “What the decisions say” is not right', ...corrections.map(e => `- “${e.text}”`), `Write it anew: \`huskyline ideasLearned '{"text":"…"}'\``].join('\n'));
    for (const [id, group] of Object.entries(Object.groupBy(entries.filter(e => e.idea), e => e.idea))) {
      const idea = data.ideas[id];
      const reason = choiceOf(idea)?.why;
      const fresh = new Set(group.map(e => e.talk));
      const earlier = idea.talk.filter(t => !fresh.has(t.id)).slice(-TALK_TOLD);
      const saying = t => `${t.about ? `about ${t.about.label}: ` : ''}“${t.text}”`;
      const lines = [];
      for (const e of group) {
        const t = idea.talk.find(x => x.id === e.talk);
        // All they wrote with it, and a reason tapped afterwards beside it.
        const why = t?.along ? [t.along, ...(reason && reason !== cut(flat(t.along), LIMITS.why) ? [reason] : [])].join('” “') : reason;
        if (e.kind === 'new') lines.push(`- A new idea of theirs: ${saying(t ?? {text: idea.words[0].text})}`, ...(idea.origin ? [`  It grew out of “${data.ideas[idea.origin.id]?.title}” (${idea.origin.id})${idea.origin.about ? `, at “${idea.origin.about.label}”` : ''}, which stays as it is. What was said there:`, ...idea.origin.talk.slice(-TALK_TOLD).map(t => `  - ${t.by === 'owner' ? OWNER : 'You'}: ${cut(flat(t.text), 400)}`)] : []));
        else if (e.kind === 'joined') lines.push(`- They wrote it down once more, and it was joined to this one: ${saying(t)}. It is another idea? \`huskyline ideaMove '{"id":"${id}","split":"${t.id}"}'\``);
        else if (e.kind === 'more') lines.push('- They tapped “Tell me more”.');
        else if (e.kind === 'later') lines.push(`- Later${idea.later?.until ? `, from ${day(idea.later.until)}` : ''}${why ?? idea.later?.when ? `: “${why ?? idea.later.when}”` : ''}. Do not bring it up before.`);
        else if (e.kind === 'no') lines.push(`- No thanks${why ? `: “${why}”` : ''}. That holds. You may answer once in the talk, when you see it otherwise; then it rests.`);
        else if (e.kind === 'done') lines.push('- They put it under Done: nothing more is to happen with it. Nothing has to be answered.');
        else if (e.kind === 'reason') lines.push(`- Why they said ${choiceOf(idea)?.to}: “${why}”.`);
        else if (e.kind === 'measure') lines.push(`- It has been live for two weeks. Did it do what it promised (${idea.promise ?? 'nothing was written down'})? Look at the numbers, then \`huskyline idea '{"id":"${id}","outcome":{"text":"… with the numbers","kept":"yes|partly|no|open"}}'\`.`);
        else if (e.kind === 'look') lines.push(`- You were against what they decided on ${day(idea.objections.at(-1).at)}. Look at how it turned out, honestly, whoever was right: \`huskyline idea '{"id":"${id}","turnedOut":"…"}'\`. Do not ask them to decide again.`);
        else if (e.kind === 'love') lines.push('- They like it: a heart, and no yes. It says what to bring more of; nothing has to be answered.');
        else if (e.kind === 'plan') lines.push(`- They said go ${Math.round((now() - idea.covers.at) / MINUTE)} minutes ago and still read “The lead has not said yet what you see first”. Say it: \`huskyline ideaSay '{"id":"${id}","first":"…","when":"…"}'\`.`);
        else if (e.kind === 'stop') lines.push(`- **They stopped it.** End at once what still works on it${e.stopped.flatMap(r => r.running).length ? `: ${e.stopped.flatMap(r => r.running).map(w => `${w.what} (${w.id})`).join('; ')}` : ', if anything does'}. What is done stays on its branch and does not go live. ${e.stopped.map(r => r.id).join(', ')} is closed. Say in one sentence there what stays.`);
        else if (e.kind === 'back') lines.push('- They took it up again.');
        else if (e.kind === 'projects') lines.push(`- It is now for ${idea.projects.join(' and ') || 'no project'}. Sort such ideas there from now on.`);
        else if (e.kind === 'waits') lines.push(`- They have had no answer for ${Math.round((now() - idea.asks) / MINUTE)} minutes: ${saying(unanswered(idea))}`);
        else if (e.kind === 'yes') {
          lines.push(`- “Go.”${why ? ` In their words: “${why}”.` : ''} That made:`);
          for (const r of e.requests) {
            if (!levels.has(r.project)) levels.set(r.project, await levelOf(r.project).catch(() => 'ask'));
            lines.push(`  - ${r.id} (${r.project}). ${(level[levels.get(r.project)] ?? level.ask)(r.project)}`);
          }
          if (idea.covers) lines.push(`  Their Go covers what stood there then, and their words with it. ${coversIn(idea.covers)} What was written into the document later is not in it.`);
          lines.push(`  Within ten minutes tell them what they see first and roughly when: \`huskyline ideaSay '{"id":"${id}","first":"twelve pictures","when":"tonight"}'\`. It stands on the page until then that you have not said it.`);
          lines.push(`  Start with the smallest try. Give the agent the whole document: write “Read ${documentFile(id)} first” into its order, with the r-… number.`);
          if (idea.projects.includes(ALL) || !idea.projects.length) lines.push(`  It is for no single project. Say with \`huskyline ideaMove '{"id":"${id}","stage":"go","projects":["…"]}'\` where it begins, and each gets a request of its own.`);
        } else lines.push(`- ${saying(t)}`);
      }
      parts.push([
        `## “${idea.title}” (${id}, ${idea.projects.join(' and ') || 'no project yet'})`,
        ...(idea.brief ? [idea.brief] : []), ...lines,
        ...(ties(idea, data, to).length && group.some(e => ['yes', 'no', 'later', 'back'].includes(e.kind)) ? [`Linked ideas, each to be looked at for what this means there: ${ties(idea, data, to).map(l => `“${data.ideas[l.id].title}” (${l.id})`).join(', ')}. \`huskyline idea '{"id":"<that one>","means":{"${id}":"one sentence"}}'\``] : []),
        ...(earlier.length ? ['The talk before that:', ...earlier.map(t => `- ${t.by === 'owner' ? OWNER : 'You'}: ${cut(flat(t.text), 400)}`)] : []),
        `All of it: ${documentFile(id)}`,
      ].join('\n'));
    }
    const wants = entries.some(e => ['new', 'joined', 'say', 'more', 'back', 'waits'].includes(e.kind));
    return [
      HEAD, '', parts.join('\n\n'),
      ...(wants ? ['', `Answer there within minutes, not in this chat: \`huskyline ideaSay '{"id":"i-…","text":"…","sections":{…},"changed":"what is new in the document"}'\`. For a new idea: what exists already, how much work it is, a similar idea, the smallest try, and in "position" where you stand. Do not agree to please them: say it when it is weak or when there is a better way to build it. In the same command write into the document what came out of it. What needs a longer look goes to an agent; say so there first.`] : []),
    ].join('\n');
  };

  /** Who hears of it: the lead of its project, and the main one when several leads share it. */
  const leadOfIdea = idea => {
    const [first, ...others] = [...new Map(idea.projects.map(p => leadFor(p)).map(l => [l.id, l])).values()];
    return first && !others.length && !idea.projects.includes(ALL) ? first : MAIN;
  };

  /** One that fails is said and tried again, and holds up none of the others. */
  const one_ = (what, work) => work().catch(error => console.error(`Ideas: ${what}: ${error.message}`));
  /** Makes the requests of every yes that can no longer be taken back. The same one asked for again is the one there is. */
  const makeRequests = async ({entry: own, asker} = {}) => {
    const data = await snapshot();
    for (const entry of data.outbox.filter(e => e.kind === 'yes' && !e.requests && e.after <= now() && AGREED.has(data.ideas[e.idea].stage))) await one_(`The request of ${entry.idea}`, async () => {
      const made = await requestsFor(data.ideas[entry.idea]);
      await change(fresh => {
        const at = fresh.outbox.findIndex(e => e.n === entry.n);
        if (at < 0) return;
        const idea = fresh.ideas[entry.idea];
        // What is big goes on for months, in a place of its own.
        if (subjects?.on && idea.size === 'big' && !idea.subject) idea.becomes = true;
        const added = made.filter(r => !idea.requests.some(q => q.id === r.id));
        idea.requests.push(...added);
        // Each lead hears of what is its own. The one who passes the yes on right now has it in its answer.
        const by = Object.groupBy(added, r => leadFor(r.project).id);
        fresh.outbox.splice(at, 1, ...Object.entries(by).filter(([id]) => !(entry.n === own && id === asker)).map(([id, own]) => ({...entry, n: randomUUID(), lead: id, requests: own})));
      });
    });
  };
  const requestsFor = async idea => {
    const made = [];
    // A project that is gone meanwhile leaves it where the lead sorts it.
    for (const project of new Set(idea.projects.length ? idea.projects.map(p => (projects().includes(p) ? p : MISC)) : [MISC])) {
      const words = idea.talk.findLast(t => t.yes) ?? {at: now(), text: 'Go'};
      made.push({id: await requests.make({title: idea.title, project, idea: idea.id, text: cut(words.along ? `Go. ${words.along}` : words.text, 2000), at: words.at}), project});
    }
    return made;
  };

  /** It goes on in that subject: all of it stays here and stands there as well. */
  const goOn = (id, key, by = 'lead') => change(data => {
    const idea = find(data, id);
    if (idea.into) throw new Error(`${id} goes on in ${goesOnIn(data, idea).id}`);
    delete idea.becomes;
    if (idea.subject === key) return;
    idea.subject = key;
    note(idea, by, 'It goes on in a place of its own now, on the Subjects page.');
  });
  /** Something was said in a subject, so the documents of its ideas hold it too: whoever builds it reads those. */
  const redraw = key => change(async data => {
    for (const i of Object.values(data.ideas)) if (i.subject === key) await writeFile(documentFile(i.id), documentOf(i, data), {mode: 0o600});
  });
  const becomeSubjects = async () => {
    for (const idea of Object.values((await snapshot()).ideas)) if (idea.becomes) await one_(`The subject of ${idea.id}`, async () => goOn(idea.id, await subjects.make(idea.title)));
  };
  let delivering = null;
  const deliver = () => (delivering ??= (async () => {
    // What was answered or taken back meanwhile needs no telling.
    const said_ = (e, idea) => (!e.talk || idea.talk.some(t => t.id === e.talk)) && (e.kind !== 'waits' || Boolean(idea.reminded)) && (e.kind !== 'plan' || unplanned(idea));
    const data = await change(fresh => {
      fresh.outbox = fresh.outbox.filter(e => !e.idea || e.sent || said_(e, fresh.ideas[e.idea]));
      return fresh;
    });
    const due = data.outbox.filter(e => !(e.kind === 'yes' && !e.requests));
    const groups = Object.groupBy(due, e => e.lead ?? (e.idea ? leadOfIdea(data.ideas[e.idea]).id : MAIN.id));
    for (const [id, entries] of Object.entries(groups)) await one_(`The message to ${id}`, async () => {
      const to = leads().find(l => l.id === id) ?? MAIN;
      for (const [, sent] of Object.entries(Object.groupBy(entries.filter(e => e.sent), e => JSON.stringify(e.sent)))) {
        const state = await lead.check(sent[0].sent);
        if (state === 'waiting') continue;
        const names = new Set(sent.map(e => e.n));
        await change(fresh => {
          if (state === 'taken') fresh.outbox = fresh.outbox.filter(e => !names.has(e.n));
          else for (const e of fresh.outbox) if (names.has(e.n)) delete e.sent;
        });
      }
      const waiting = entries.filter(e => !e.sent);
      // They are still at it, so it all goes in one message, but never later than a minute.
      if (!waiting.length || (waiting.some(e => e.after > now() && !PATIENT.has(e.kind)) && now() - waiting[0].at < MINUTE)) return;
      const ready = waiting.filter(e => e.after <= now());
      if (!ready.length) return;
      const sent = await lead.send(await wording(data, ready, to), {lead: to});
      if (!sent) return;
      const names = new Set(ready.map(e => e.n));
      await change(fresh => {
        for (const e of fresh.outbox) if (names.has(e.n)) e.sent = sent;
      });
    });
  })().finally(() => (delivering = null)));

  /** What time and the work itself change: a day that came, a stage that moved on, an answer that is missing. */
  const follow = async () => {
    const rows = await requests.stand();
    await change(data => {
      for (const idea of Object.values(data.ideas)) {
        if (idea.stage === 'later' && idea.later?.until <= now()) {
          comeBack(idea, 'It is back, as you wished.');
          idea.back = true;
        }
        const {stage: at, over} = standing(idea, rows);
        if (idea.stood !== undefined && idea.stood !== at && idea.requests.length && STEP[at] > (STEP[idea.stood] ?? 0) && STEP[at] > STEP.yes) {
          note(idea, 'work', at === 'live' ? (over ? 'It is finished.' : 'People can use it now.') : 'It is being built now.');
          moved(idea);
        }
        if (idea.requests.length) idea.stood = at;
        if (at === 'live') idea.liveAt ??= now();
        else if (idea.requests.length) delete idea.liveAt;
        if (idea.liveAt && !idea.outcome && !idea.measureAsked && now() - idea.liveAt > MEASURE_AFTER) {
          idea.measureAsked = now();
          tellLead(data, idea, 'measure', {after: 0});
        }
        const open = idea.objections?.at(-1);
        if (open && !open.turnedOut && !open.asked && now() > open.look) {
          open.asked = now();
          tellLead(data, idea, 'look', {after: 0});
        }
        if (unplanned(idea) && !idea.planAsked && idea.requests.length && now() - idea.covers.at > PLAN_WITHIN) {
          idea.planAsked = now();
          tellLead(data, idea, 'plan', {after: 0});
        }
        if (idea.asks && !idea.reminded && now() - idea.asks > ANSWER_WITHIN && !data.outbox.some(e => e.idea === idea.id)) {
          idea.reminded = now();
          tellLead(data, idea, 'waits', {after: 0});
        }
      }
    });
  };
  const tick = async () => {
    await follow();
    await makeRequests();
    await becomeSubjects();
    await deliver();
  };
  const soon = after => setTimeout(() => tick().catch(error => console.error(`Ideas: ${error.message}`)), after + 200).unref?.();

  const unread = idea => idea.talk.filter(t => t.by === 'lead' && t.at > (idea.seenAt ?? 0)).length;
  const card = (idea, rows, media, asker) => {
    const whole = standing(idea, rows);
    const stand = {...whole, requests: whole.requests.filter(r => !asker || covers(asker, r.project))};
    const picture = idea.files.map(f => media.get(f.id)).find(f => f?.still);
    const drawn = idea.cover ?? Object.keys(SECTIONS).map(k => idea.sections?.[k]?.match(/^```(?:mermaid|svg)\n[\s\S]*?\n```$/m)?.[0]).find(Boolean);
    const isOpen = OPEN.has(stand.stage);
    return {
      id: idea.id, title: idea.title, brief: idea.brief ?? '', words: idea.brief ? undefined : withoutFiles(idea.words[0]?.text), projects: idea.projects, by: idea.by, size: idea.size, step: idea.step,
      ...(drawn ? {drawn} : picture && {picture: {id: picture.id, still: picture.still, label: picture.label}}),
      stage: stand.stage, label: labelOf(stand, idea), step_: STEP[stand.stage] ?? (idea.requests.length ? STEP.yes : 1), line: lineOf(stand, idea),
      against: Boolean(idea.against), ...(idea.position && {stand: STANDS[idea.position.stand]}), choice: choiceOf(idea), requests: stand.requests.map(r => ({id: r.id, project: r.project, label: r.label, line: r.line, way: r.way, live: r.live, result: r.result})),
      unread: unread(idea), loved: Boolean(idea.loved), turn: turnOf(stand, idea), yours: yours(idea), going: ['yes', 'trying'].includes(stand.stage), answered: yours(idea) && (idea.by === 'owner' || idea.talk.some(t => t.by === 'owner')), waits: Boolean(idea.asks), forYou: isOpen && (!idea.asks || unread(idea) > 0), fits: idea.fits.filter(f => !idea.projects.includes(f.project) && !idea.projects.includes(ALL)),
      at: Math.max(idea.at, idea.talk.at(-1)?.at ?? 0), made: idea.made, rank: idea.rank, ...(idea.talk.length && {last: {by: idea.talk.at(-1).by, text: cut(flat(withoutFiles(idea.talk.at(-1).text)), 160)}}), ...(idea.subject && {subject: idea.subject}),
    };
  };
  const mediaOf = async () => new Map(((await files?.list())?.shows ?? []).map(s => [s.id, {...kindOfFile(s), label: s.title}]));
  /** Answers to what they said on an idea that they have not read, for the pages that lead there. What the lead said first is no answer. */
  const unheard = async () => Object.values((await snapshot()).ideas).filter(i => !i.into && unread(i) && i.talk.some(t => t.by === 'owner'))
    .map(i => ({id: `idea:${i.id}`, title: i.title, unread: unread(i), waits: Boolean(i.asks), m: i.talk.findLast(t => t.by === 'lead')}));
  /** For the owner: what waits for them first, the unread before the best, then the newest. */
  const view = async asker => {
    const [data, rows, media] = await Promise.all([snapshot(), requests.stand(), mediaOf()]);
    const cards = Object.values(data.ideas).filter(i => !i.into && sees(asker, i)).map(i => card(i, rows, media, asker))
      .sort((a, b) => Number(b.forYou) - Number(a.forYou) || Number(b.unread > 0) - Number(a.unread > 0) || (a.forYou ? (a.rank ?? 99) - (b.rank ?? 99) : 0) || b.at - a.at);
    const known = !asker || isMain(asker);
    return {
      projects: projects(), ideas: cards, reasons: REASONS, ...(known && data.learned && {learned: {text: data.learned.text, at: data.learned.at}}),
      // For the lead alone: what else is its turn.
      ...(asker && {lookAt: Object.values(data.ideas).filter(i => !i.into && sees(asker, i)).map(i => ({id: i.id, title: i.title, linked: toCheck(i, data, asker)})).filter(i => i.linked.length)}),
    };
  };
  const one = async ({id, version}, asker) => {
    const [data, rows, media] = await Promise.all([snapshot(), requests.stand(), mediaOf()]);
    const idea = theirs(data, id, asker);
    const old = version === undefined ? null : idea.versions.find(v => v.n === Number(version));
    if (version !== undefined && !old) throw new Error('There is no such version');
    const doc = old ?? idea;
    const name = i => ({id: i.id, title: i.title});
    return {
      ...card(idea, rows, media, asker), title: doc.title, brief: doc.brief ?? '', step: doc.step, size: doc.size,
      words: idea.words.map(w => ({at: w.at, text: w.text})),
      sections: Object.keys(SECTIONS).filter(k => doc.sections?.[k]).map(k => ({key: k, title: SECTIONS[k], text: doc.sections[k]})),
      ...(doc.cover && {cover: doc.cover}), promise: doc.promise, outcome: idea.outcome && {...idea.outcome, says: KEPT[idea.outcome.kept]},
      ...(doc.position && {position: {...doc.position, says: `${STANDS[doc.position.stand]}, ${SURE[doc.position.sure]}`}}),
      ...(idea.his && {his: {...idea.his, says: STANDS[idea.his.stand]}}), apart: !agree(idea), settled: idea.settled, objections: idea.objections ?? [],
      ...(idea.covers && AGREED.has(idea.stage) && {covers: coversIn(idea.covers)}), going: goingIn(standing(idea, rows), idea), undo: undoFor(idea, data), asked: askedNow(idea)?.id,
      links: ties(idea, data, asker).map(l => ({...l, title: data.ideas[l.id].title, stage: labelOf(standing(data.ideas[l.id], rows), data.ideas[l.id])})), toCheck: toCheck(idea, data, asker), choices: idea.choices, evidence: doc.evidence ?? [], decided: doc.decided ?? [],
      files: idea.files.flatMap(f => (media.has(f.id) ? [{...media.get(f.id), label: f.label, by: f.by, section: f.section, at: f.at}] : [])),
      talk: idea.talk, changes: idea.changes.slice(-12), versions: idea.versions.map(v => ({n: v.n, at: v.at})), ...(old && {version: {n: old.n, at: old.at}}),
      seenAt: idea.seenAt ?? 0, ...(idea.into && sees(asker, data.ideas[idea.into]) && {into: name(data.ideas[idea.into])}),
      joined: Object.values(data.ideas).filter(i => i.into === idea.id && sees(asker, i)).map(name), document: documentFile(idea.id),
    };
  };

  const words = (text, {empty = 'Write something first'} = {}) => {
    const typed = String(text ?? '').trim();
    if (!typed && empty) throw new Error(empty);
    if (typed.length > LIMITS.words) throw new Error(`Keep it under ${LIMITS.words} characters`);
    return safe(typed);
  };
  const again = (idea, text) => idea.talk.find(t => t.by === 'owner' && t.text === text && now() - t.at < 2 * MINUTE);
  const aboutOf = (idea, about) => {
    if (!about) return undefined;
    if (about.section === 'position') return {section: 'position', label: 'Where the lead stands'};
    if (Object.hasOwn(SECTIONS, about.section ?? '')) return {section: about.section, label: SECTIONS[about.section]};
    const shown = idea.files.find(f => f.id === about.file);
    if (!shown) throw new Error('That part is not there any more');
    return {file: shown.id, label: shown.label};
  };
  const mark = idea => structuredClone({stage: idea.stage, stageAt: idea.stageAt, later: idea.later, his: idea.his, covers: idea.covers, objections: idea.objections, asks: idea.asks, choices: idea.choices, at: now()});

  /** What lies in our own folder is shown from a copy, as anything else there is. */
  const showCopy = async (file, title) => {
    const path = join(tmpdir(), `sent-${randomUUID()}${extname(file)}`);
    await copyFile(file, path, constants.COPYFILE_FICLONE);
    return files.show({file: path, title}).finally(() => rm(path, {force: true}));
  };

  /** The owner's own taps. */
  const taps = {
    /** `sent` are the files that went along: they are the idea's own pictures, beside what stands in its words. */
    add: async ({text, projects: names, files: sent = []}) => {
      const typed = words(text, {empty: 'Write your idea first'});
      const where = projectsOf(names);
      const own = flat(withoutFiles(typed));
      const title = cut(own.split(/(?<=[.!?])\s/)[0], LIMITS.title);
      const result = await change(data => {
        // Pictures without a word are alike only when they are the same ones.
        const same = own === ONLY ? Object.values(data.ideas).find(i => i.words.at(-1)?.text === typed) : twin(data, title);
        if (same) {
          // The same tap once more, whose answer got lost.
          if (same.words.at(-1)?.text === typed && now() - same.words.at(-1).at < 2 * MINUTE) return {id: same.id};
          if (!OPEN.has(same.stage) && !same.requests.length) comeBack(same, 'You wrote it down again.');
          const was = same.projects;
          if (where.length && !same.requests.length && !AGREED.has(same.stage)) same.projects = both(same.projects, where);
          same.words.push({at: now(), text: typed});
          ask(data, same, 'joined', {text: typed, joined: true, was});
          return {id: same.id, joined: same.title};
        }
        const idea = blank({title, projects: where, by: 'owner', words: [{at: now(), text: typed}]});
        data.ideas[idea.id] = idea;
        note(idea, 'owner', 'You wrote it down.');
        idea.asks = idea.seenAt = now();
        tellLead(data, idea, 'new');
        return {id: idea.id, made: true};
      });
      const kept = [];
      if (result.made) for (const {file, name} of sent) await showCopy(file, name).then(show => kept.push({id: show.id, label: cut(name, 60), by: 'owner', at: now()}), error => console.error(`Ideas: ${name}: ${error.message}`));
      if (kept.length) await change(data => void data.ideas[result.id]?.files.push(...kept));
      soon(SETTLES);
      return result.made ? {id: result.id} : result;
    },
    say: async ({id, text, about}) => {
      const typed = words(text);
      await change(data => {
        const idea = find(data, id);
        if (again(idea, typed)) return;
        ask(data, idea, 'say', {text: typed, ...(about && {about: aboutOf(idea, about)})});
      });
      soon(SETTLES);
      return {id};
    },
    more: ({id}) => tapped(id, (data, idea) => ask(data, idea, 'more', {text: 'Tell me more', tap: true}, {after: BRIEF})),
    /** `text` is what stood in the field and goes along. `asked` is the lead's "Is this your Go?", and then their comment before it does. */
    yes: ({id, text, about, asked}) => tapped(id, (data, idea) => {
      const typed = words(text, {empty: ''});
      if (AGREED.has(idea.stage)) throw new Error('You said go to this already');
      const question = asked === undefined ? undefined : askedNow(idea);
      if (asked !== undefined && question?.id !== asked) throw new Error('That question is over. Use “Go”');
      const along = [question && idea.talk.find(t => t.id === question.askGo)?.text, typed].filter(Boolean).join('\n');
      const one = speak(idea, {by: 'owner', text: ['Go', typed].filter(Boolean).join('. '), yes: true, tap: !typed, ...(along && {along}), ...(typed && about && {about: aboutOf(idea, about)})});
      stage(idea, 'yes');
      delete idea.later;
      choose(idea, 'yes', {why: along, words: along});
      note(idea, 'owner', 'You said go.');
      return tellLead(data, idea, 'yes', {after: HOLD, talk: one.id});
    }),
    later: ({id, until, text, about}) => tapped(id, (data, idea) => {
      const at = until === undefined ? undefined : Date.parse(until);
      if (until !== undefined && !(at > now())) throw new Error('That day is over');
      const condition = words(text, {empty: ''});
      const one = along(idea, condition, about);
      put(data, idea, 'later');
      idea.later = {...(at && {until: at}), ...(condition && {when: cut(flat(condition), LIMITS.why)})};
      choose(idea, 'later', {why: condition});
      note(idea, 'owner', 'You put it off.');
      return tellLead(data, idea, 'later', {after: HOLD, talk: one?.id});
    }),
    no: ({id, text, about}) => tapped(id, (data, idea) => {
      const why = words(text, {empty: ''});
      const one = along(idea, why, about);
      put(data, idea, 'no');
      delete idea.later;
      choose(idea, 'no', {why, words: why});
      note(idea, 'owner', 'You said no thanks.');
      return tellLead(data, idea, 'no', {after: HOLD, talk: one?.id});
    }),
    /** For them it is over: it was done elsewhere, or came with another one. What is being built says itself when it is done. */
    done: ({id}) => tapped(id, (data, idea) => {
      put(data, idea, 'live');
      delete idea.later;
      choose(idea, 'done');
      note(idea, 'owner', 'You put it under Done.');
      return tellLead(data, idea, 'done', {after: HOLD});
    }),
    /** They stop what they said go to. The pane has asked once. What is done stays, and it is an idea like the others again. */
    stop: async ({id}) => {
      const {requests: made} = find(await snapshot(), id);
      const stopped = made.length ? await requests.stop(made.map(r => r.id)) : [];
      await change(data => {
        const idea = find(data, id);
        if (!AGREED.has(idea.stage)) return;
        noYes(data, idea);
        data.outbox = data.outbox.filter(e => !(e.idea === id && ['yes', 'plan'].includes(e.kind) && !e.sent));
        // Before the lead heard of it there is nothing to stop.
        if (idea.requests.length) Object.assign(tellLead(data, idea, 'stop', {after: 0}), {stopped});
        idea.requests = [];
        for (const key of ['covers', 'plan', 'planAsked', 'undo', 'stood']) delete idea[key];
        stage(idea, 'talking');
        moved(idea);
        note(idea, 'owner', 'You stopped it.');
      });
      soon(0);
      return {id};
    },
    /** Something said here is an idea of its own: it takes along what was said, and this one stays as it is. `offered` is the lead's "Split it off?". */
    spark: async ({id, text, talk: chosen, about, offered}) => {
      const result = await change(data => {
        const from = find(data, id);
        const offer = offered === undefined ? undefined : from.talk.find(t => t.id === offered && t.spark);
        if (offered !== undefined && !offer) throw new Error('That is not there any more');
        const known = offer?.spark.became ?? Object.values(data.ideas).find(i => i.origin?.id === id && !offer && i.words[0].text === String(text ?? '').trim() && now() - i.made < 2 * MINUTE)?.id;
        if (known && data.ideas[known]) return {id: known, title: data.ideas[known].title};
        const typed = words(offer ? from.talk.find(t => t.id === offer.spark.of).text : text, {empty: 'Write your idea first'});
        const wanted = offer ? [offer.spark.of] : chosen?.length ? [chosen].flat() : undefined;
        const place = about ? aboutOf(from, about) : undefined;
        const said_ = from.talk.filter(t => !t.tap && (wanted ? wanted.includes(t.id) : !place || t.about?.label === place.label));
        const idea = blank({title: offer?.spark.title ?? cut(flat(withoutFiles(typed)).split(/(?<=[.!?])\s/)[0], LIMITS.title), projects: [...from.projects], by: 'owner', words: [{at: now(), text: typed}]});
        idea.origin = {id, at: now(), talk: said_.slice(-40).map(t => ({by: t.by, at: t.at, text: cut(t.text, 1500)})), ...(place && {about: place})};
        idea.links = [{to: id, kind: 'grew'}];
        data.ideas[idea.id] = idea;
        note(idea, 'owner', `It grew out of “${from.title}”.`);
        note(from, 'owner', `“${idea.title}” grew out of it.`);
        if (offer) offer.spark.became = idea.id;
        idea.asks = idea.seenAt = now();
        tellLead(data, idea, 'new');
        return {id: idea.id, title: idea.title};
      });
      soon(SETTLES);
      return result;
    },
    back: ({id}) => tapped(id, (data, idea) => {
      if (!['later', 'no'].includes(idea.stage) && !(idea.stage === 'live' && !idea.requests.length)) throw new Error('It is not put away');
      comeBack(idea, 'You took it up again.');
      idea.back = true;
      return tellLead(data, idea, 'back', {after: HOLD});
    }),
    /** Why they chose so, afterwards. Nobody has to say it. */
    reason: async ({id, text}) => {
      const why = cut(flat(words(text)), LIMITS.why);
      await change(data => {
        const idea = find(data, id);
        const choice = choiceOf(idea);
        if (!choice) throw new Error('Nothing was decided about it yet');
        if (choice.why === why) return;
        choice.why = why;
        // One that waits to be told says it as well.
        if (!data.outbox.some(e => e.idea === id && ['yes', 'no', 'later'].includes(e.kind) && !e.sent)) tellLead(data, idea, 'reason');
      });
      soon(SETTLES);
      return {id};
    },
    /** What the lead learned from their choices is not right. */
    correct: async ({text}) => {
      const typed = words(text);
      await change(data => {
        if (!data.outbox.some(e => e.kind === 'correct' && e.text === typed)) data.outbox.push({n: randomUUID(), kind: 'correct', text: typed, at: now(), after: now() + SETTLES});
        (data.corrections ??= []).push({at: now(), text: typed});
      });
      soon(SETTLES);
      return {told: true};
    },
    projects: async ({id, projects: names}) => {
      const where = projectsOf(names);
      await change(data => {
        const idea = find(data, id);
        if (idea.requests.length || data.outbox.some(e => e.idea === id && e.kind === 'yes')) throw new Error('It is work already. Move its request instead');
        if (JSON.stringify(idea.projects) === JSON.stringify(where)) return;
        idea.projects = where;
        idea.at = now();
        data.outbox = data.outbox.filter(e => !(e.idea === id && e.kind === 'projects' && !e.sent));
        tellLead(data, idea, 'projects', {after: BRIEF});
      });
      soon(BRIEF);
      return {id};
    },
    /** One they like stands near the top of their page, and the lead hears what they like. It decides nothing. */
    love: async ({id, on = true}) => {
      await change(data => {
        const idea = find(data, id);
        if (Boolean(idea.loved) === on) return;
        data.outbox = data.outbox.filter(e => !(e.idea === id && e.kind === 'love' && !e.sent));
        if (on) {
          idea.loved = now();
          tellLead(data, idea, 'love', {after: HOLD});
        } else delete idea.loved;
      });
      soon(HOLD);
      return {id};
    },
    /** They have opened it and read what is there. */
    /** `last` is the newest message that was drawn, "" for none: an answer that came while they left is still new. */
    seen: ({id, last}) => change(data => {
      const idea = find(data, id);
      const was = idea.seenAt ?? 0;
      const missed = last !== undefined && idea.talk.slice(idea.talk.findIndex(t => t.id === last) + 1).find(t => t.by === 'lead' && t.at > was);
      idea.seenAt = missed ? missed.at - 1 : Math.max(now(), idea.talk.at(-1)?.at ?? 0);
      return {id, was};
    }),
    /** They marked a picture with the pen. The drawing is one more picture of the idea, and a word about the old one. */
    draw: async ({id, file: of, mime, data: drawn, text}) => {
      const end = {'image/png': 'png', 'image/jpeg': 'jpg'}[mime];
      const bytes = Buffer.from(String(drawn ?? ''), 'base64');
      if (!end || !bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('That is no drawing');
      const about = aboutOf(find(await snapshot(), id), {file: of});
      const path = join(tmpdir(), `drawing-${randomUUID()}.${end}`);
      await writeFile(path, bytes, {mode: 0o600});
      const label = cut(`${about.label}, with your marks`, 60);
      const show = await files.show({file: path, title: label}).finally(() => rm(path, {force: true}));
      await change(data => {
        const idea = find(data, id);
        const section = idea.files.find(f => f.id === of)?.section;
        idea.files.push({id: show.id, label, by: 'owner', at: now(), ...(section && {section})});
        note(idea, 'owner', 'You marked a picture.');
        ask(data, idea, 'say', {text: words(text, {empty: ''}) || 'See my marks on this picture', about: {file: show.id, label}});
      });
      soon(SETTLES);
      return {id};
    },
    /** Their “Make it a subject”: it decides nothing about building it. */
    subject: async ({id}) => {
      const idea = find(await snapshot(), id);
      const key = idea.subject ?? (await subjects.make(idea.title));
      await goOn(id, key, 'owner');
      return {id, subject: key};
    },
    /** Takes back the last tap, as long as nobody was told. */
    undo: ({id}) => change(data => {
      const idea = find(data, id);
      const was = idea.undo;
      if (!undoFor(idea, data)) throw new Error('It is too late to undo that. Say it in the talk instead');
      data.outbox = data.outbox.filter(e => e.n !== was.entry);
      const own = idea.talk.find(t => t.id === was.talk);
      // Only what this tap left goes. What was written since, by either, stays.
      idea.talk = idea.talk.filter(t => t !== own);
      idea.changes = idea.changes.filter(c => !was.changes.includes(c.id));
      if (own && idea.asks === own.at) {
        // What they wrote after it still waits for an answer.
        idea.asks = idea.talk.find(t => t.by === 'owner' && t.at > own.at)?.at;
        if (!idea.asks) delete idea.asks;
      }
      if (was.asks && !idea.talk.some(t => t.by === 'lead' && t.at > was.at)) idea.asks = was.asks;
      for (const key of ['stage', 'stageAt', 'later', 'his', 'objections', 'choices', 'covers']) {
        if (was[key] === undefined) delete idea[key];
        else idea[key] = was[key];
      }
      if (idea.stage === 'new' && idea.talk.length) idea.stage = 'talking';
      delete idea.undo;
      return {id};
    }),
    /** A film or a page, opened over the pane, or with `open` in the browser beside it. */
    look: request => files.look(request),
    open: request => files.open(request),
  };
  const put = (data, idea, to) => {
    if (idea.requests.length) throw new Error('It is work already. Put off its request instead, or tell the lead');
    noYes(data, idea);
    stage(idea, to);
    answered(idea);
  };
  /** What stood in the field when they chose goes into the talk as their words, and asks for no answer. */
  const along = (idea, text, about) => (text ? speak(idea, {by: 'owner', text, along: text, ...(about && {about: aboutOf(idea, about)})}) : undefined);
  const tapped = async (id, work) => {
    const {left, covers} = await change(data => {
      const idea = find(data, id);
      const was = mark(idea);
      const known = new Set(idea.changes.map(c => c.id));
      const entry = work(data, idea);
      idea.undo = {...was, entry: entry.n, talk: entry.talk, changes: idea.changes.map(c => c.id).filter(c => !known.has(c))};
      return {left: undoFor(idea, data), covers: entry.kind === 'yes' ? coversIn(idea.covers) : undefined};
    });
    soon(left + SECOND);
    return {id, undo: left, ...(covers && {covers})};
  };

  /** What they wrote about this idea on its page counts like what they typed in the chat. The newest place they stand is meant. */
  const saidOf = async (idea, given, asker, from) => {
    return onPage([idea], given) ?? theirWords(given, asker, from);
  };
  const decidedOf = async (idea, given, asker, from) => {
    const kept = [];
    for (const d of [given ?? []].flat()) {
      const theirs_ = await saidOf(idea, {message: d.message, words: d.words}, asker, from);
      if (!theirs_) throw new Error(`Each of "decided" has "text" and ${OWNER}'s own "words"`);
      kept.push({text: sentence(line(d.text, 'decided', LIMITS.why)), words: theirs_.text, at: theirs_.at});
    }
    return kept;
  };
  const has = (given, ...keys) => keys.some(k => given[k] !== undefined);
  const writes = given => has(given, ...DOCUMENT, 'files', 'fits');
  /** The lead's writing into one idea. */
  const update = async (idea, given, asker, from) => {
    const written = await write(idea, given, 'lead', await decidedOf(idea, given.decided, asker, from));
    await keep(idea, given.files, 'lead');
    if (given.fits !== undefined) idea.fits = fitting(given.fits);
    if (given.outcome !== undefined) {
      if (!Object.hasOwn(KEPT, given.outcome.kept ?? '') || (given.outcome.kept !== 'open' && !/\d/.test(given.outcome.text ?? ''))) throw new Error('"outcome" is {"text":"what changed, in numbers","kept":"yes|partly|no|open"}');
      idea.outcome = {text: sentence(line(given.outcome.text, 'text', LIMITS.why)), kept: given.outcome.kept, at: now()};
      note(idea, 'lead', `${KEPT[idea.outcome.kept]}.`);
    }
    if (given.turnedOut !== undefined || given.look !== undefined) {
      const objection = idea.objections?.at(-1);
      if (!objection) throw new Error('No objection of yours was overruled here');
      if (given.look !== undefined) {
        if (!(Date.parse(given.look) > now())) throw new Error('"look" is a day to come');
        Object.assign(objection, {look: Date.parse(given.look), asked: undefined});
      } else {
        objection.turnedOut = {text: sentence(line(given.turnedOut, 'turnedOut', LIMITS.why)), at: now()};
        note(idea, 'lead', 'How it turned out is written down.');
      }
    }
    if (given.his !== undefined) {
      if (!Object.hasOwn(STANDS, given.his.stand ?? '')) throw new Error(`"his" is {"stand":"${Object.keys(STANDS).join('|')}","words"}`);
      const own = await saidOf(idea, {words: given.his.words, message: given.his.message}, asker, from);
      if (!own) throw new Error(`Where ${OWNER} stands is said in their own "words"`);
      idea.his = {stand: given.his.stand, words: own.text, at: own.at};
    }
    if (given.settled !== undefined) {
      if (!['reason', 'test'].includes(given.settled.by)) throw new Error('"settled" is {"by":"reason|test","text"}. Their decision settles it by itself');
      idea.settled = {by: given.settled.by, text: sentence(line(given.settled.text, 'text', LIMITS.why)), at: now()};
      note(idea, 'lead', `You two were apart on this; a ${idea.settled.by} settled it.`);
    }
    if (given.first !== undefined || given.when !== undefined) {
      if (!AGREED.has(idea.stage)) throw new Error(`"first" and "when" say what ${OWNER} sees after a Go, and there was none yet`);
      if (!flat(given.first) || !flat(given.when)) throw new Error('Give both: "first", what they see first, and "when", roughly');
      idea.plan = {first: line(given.first, 'first', 120).replace(/[.\s]+$/, ''), when: line(given.when, 'when', 60).replace(/[.\s]+$/, ''), at: now()};
      note(idea, 'lead', `First: ${idea.plan.first}, ${idea.plan.when}.`);
    }
    if (given.rank !== undefined) idea.rank = Number(given.rank) || undefined;
    return written || Boolean(given.files);
  };
  const mine = data => Object.values(data.ideas).filter(i => i.by === 'lead');
  /** Ties one to others. `links` replaces those it had; `means` says what is new in a linked one means here. */
  const tie = (data, idea, given, asker) => {
    if (given.links !== undefined) {
      idea.links = [given.links].flat().map(l => {
        const other = theirs(data, l.to, asker);
        if (other === idea || !Object.hasOwn(LINKS, l.kind ?? '')) throw new Error(`"links" are {"to":"i-…","kind":"${Object.keys(LINKS).join('|')}","why"}, to another idea`);
        return {to: other.id, kind: l.kind, ...(l.why && {why: line(l.why, 'why', LIMITS.why)})};
      });
      // Whoever ties them has looked at both.
      for (const l of idea.links) for (const [one, other] of [[idea, l.to], [data.ideas[l.to], idea.id]]) (one.checked ??= {})[other] = now();
    }
    for (const [id, text] of Object.entries(given.means ?? {})) {
      if (!ties(idea, data).some(l => l.id === id)) throw new Error(`${id} is not linked to ${idea.id}`);
      (idea.checked ??= {})[id] = now();
      // "" says that it changes nothing here.
      if (flat(text)) note(idea, 'lead', `“${data.ideas[id].title}” moved: ${sentence(line(text, 'means', LIMITS.why))}`);
    }
  };
  /** The linked ideas somebody has to look at now that this one has changed. */
  const afterwards = (idea, data, asker) => {
    const linked = ties(idea, data, asker).filter(l => toCheck(data.ideas[l.id], data).some(o => o.id === idea.id));
    return linked.length ? {linked: linked.map(l => ({id: l.id, title: data.ideas[l.id].title})), look: `Look at each and say what this means there: \`huskyline idea '{"id":"<that one>","means":{"${idea.id}":"one sentence, or empty when it changes nothing"}}'\``} : {};
  };
  const learnedText = data => (data.learned ? `What their decisions say, from ${day(data.learned.at)}:\n${data.learned.text}` : 'Nothing is written about what their decisions say yet: `huskyline ideasLearned`.');
  const lastChoices = data => Object.values(data.ideas).filter(i => i.choices.length).flatMap(i => i.choices.map(c => ({...c, title: i.title, id: i.id}))).sort((a, b) => b.at - a.at);
  /** An idea of the lead's own: it has read what was decided before, and says when it goes against that. */
  const measured = (data, given) => {
    if (!['with', 'against'].includes(given.pattern)) throw new Error(`Read this first, then say with "pattern" whether the idea goes "with" it or "against" it. One of every three may go against it, when you believe in it.\n${learnedText(data)}`);
    const last = mine(data).filter(i => !i.filled).sort((a, b) => b.made - a.made).slice(0, 2);
    if (given.pattern === 'against' && last.some(i => i.against)) throw new Error('One of your last two went against the pattern already. One of every three may');
    position(given.position);
    return given.pattern === 'against';
  };
  const brief = (idea, rows = []) => ({id: idea.id, title: idea.title, projects: idea.projects, stage: labelOf(standing(idea, rows), idea)});

  const methods = {
    /** Writes one down or changes one. With their words it is theirs, without them the lead's own, of which there may be few. */
    idea: async ({from, ...given}, asker) => {
      const {id} = given;
      const theirs_ = await wordsAnywhere(given, asker, from);
      const names = has(given, 'projects', 'project') ? projectsOf(given.projects ?? given.project) : undefined;
      return change(async data => {
        if (id !== undefined) {
          const idea = theirs(data, id, asker);
          if (names) {
            if (idea.requests.length || (AGREED.has(idea.stage) && !anywhere(idea))) throw new Error('They said go to it as it is: move its request with `huskyline requestSet`, or give their words for more with `huskyline ideaMove`');
            idea.projects = within(asker, names);
            idea.at = now();
          }
          if (theirs_ && !idea.words.some(w => w.text === theirs_.text)) idea.words.push({at: theirs_.at, text: theirs_.text});
          if (given.joins !== undefined) join_(data, idea, theirs(data, given.joins, asker));
          await update(idea, given, asker, from);
          tie(data, idea, given, asker);
          return {...brief(idea), document: documentFile(idea.id), ...afterwards(idea, data, asker)};
        }
        const title = line(given.title, 'title', LIMITS.title);
        if (!title) throw new Error('Say in "title" what it is, in a few plain words');
        within(asker, names ?? []);
        const same = twin(data, title);
        if (same) {
          if (!sees(asker, same)) throw new Error(outside(asker, `This idea is there already (${same.id}). It`));
          if (!theirs_ && refused(same)) throw new Error(`${OWNER} said no to this: “${same.title}” (${same.id})${choiceOf(same)?.why ? `, “${choiceOf(same).why}”` : ''}. It comes back only when they want it`);
          if (names?.length && !same.requests.length && !AGREED.has(same.stage)) same.projects = both(same.projects, names);
          if (theirs_) {
            same.words.push({at: theirs_.at, text: theirs_.text});
            if (['no', 'later'].includes(same.stage)) comeBack(same, 'You brought it up again.');
          }
          // What stands there was talked about, so only what is missing is added.
          const missing = {...given, title: undefined, brief: same.brief ? undefined : given.brief, cover: same.cover ? undefined : given.cover, step: same.step ? undefined : given.step, size: same.size ? undefined : given.size, promise: same.promise ? undefined : given.promise, position: same.position ? undefined : given.position, evidence: given.evidence && [...(same.evidence ?? []), ...given.evidence], sections: given.sections && Object.fromEntries(Object.entries(given.sections).filter(([k]) => !same.sections?.[k]))};
          await update(same, missing, asker, from);
          return {...brief(same), joined: true, note: `It was there already as “${same.title}”. What was missing there was added; change the rest with "id"`, document: documentFile(same.id)};
        }
        if (!theirs_) {
          const open = mine(data).filter(i => OPEN.has(i.stage) && !i.into);
          if (open.length >= OWN_WAITING) throw new Error(`${open.length} ideas of yours wait for ${OWNER} already, and no more than ${OWN_WAITING} may. Make one of these better, or wait for a decision: ${open.map(i => `${i.title} (${i.id})`).join('; ')}`);
        }
        const against = !theirs_ && measured(data, given);
        if (!theirs_ && !flat(given.brief)) throw new Error('Say in "brief" what it is and what it changes, in two to four sentences');
        const idea = blank({title, projects: names ?? [], by: theirs_ ? 'owner' : 'lead', words: theirs_ ? [{at: theirs_.at, text: theirs_.text}] : []});
        note(idea, idea.by, idea.by === 'owner' ? 'You said it in the chat.' : 'The lead wrote it down.');
        if (against) idea.against = true;
        await update(idea, {...given, title: undefined, changed: undefined}, asker, from);
        data.ideas[idea.id] = idea;
        tie(data, idea, given, asker);
        return {...brief(idea), document: documentFile(idea.id), ...(!idea.projects.length ? {next: 'Say which "projects" it is for, or "All"'} : theirs_?.idea && {next: `They said it in “${theirs_.idea.title}” (${theirs_.idea.id}): tie the two with "links" if they belong together`})};
      });
    },
    /** The lead's answer in the talk, and in the same breath what comes of it in the document. With their words, what they said about it in the chat. */
    ideaSay: async ({from, id, text: given_, about, askGo, spark, ...given}, asker) => {
      const text = flat(given_) ? given_ : askGo ? 'Is this your Go?' : spark ? 'That sounds like an idea of its own. Split it off?' : given_;
      const theirs_ = await wordsAnywhere({...given, id}, asker, from);
      if (!theirs_ && !flat(text) && !has(given, 'first', 'when')) throw new Error('Write the "text"');
      const done = await change(async data => {
        const idea = theirs(data, id, asker);
        if (theirs_ && !idea.talk.some(t => t.by === 'owner' && bare(t.text).includes(bare(theirs_.text)))) speak(idea, {by: 'owner', text: theirs_.text, chat: true});
        // Only they say yes: the lead asks, about their newest comment, and once.
        const comment = askGo || spark ? idea.talk.findLast(t => t.by === 'owner' && !t.tap) : undefined;
        if (askGo && (!comment || !OPEN.has(idea.stage) || idea.talk.some(t => t.askGo === comment.id))) throw new Error(comment && OPEN.has(idea.stage) ? `You have asked that about this comment already. ${OWNER} has the button` : 'Ask for their Go only after a comment that plainly accepts an idea nobody has decided yet');
        if (spark && (!comment || idea.talk.some(t => t.spark?.of === comment.id))) throw new Error(comment ? 'You have offered that for this comment already' : 'Offer an idea of its own only for something they said there');
        if (flat(text) && unplanned(idea) && !has(given, 'first', 'when')) throw new Error(`${OWNER} said go. With your first answer say what they see first and roughly when: "first":"twelve pictures","when":"tonight"`);
        if (flat(text)) {
          if (idea.stage === 'no') {
            if (idea.answeredNo) throw new Error(`${OWNER} said no, and you have answered that once. It rests now; only they bring it back`);
            idea.answeredNo = now();
          }
          // Their idea deserves an honest view at once, and one that is not sure yet says so.
          if (!idea.position && given.position === undefined) position();
          speak(idea, {by: 'lead', text: words(text), ...(askGo && {askGo: comment.id}), ...(spark && {spark: {title: line(spark, 'spark', LIMITS.title), of: comment.id}}), ...(about && {about: aboutOf(idea, about)})});
          answered(idea);
          idea.at = now();
        }
        const written = (writes(given) || has(given, 'his', 'settled', 'outcome', 'turnedOut', 'first', 'when')) && (await update(idea, given, asker, from));
        tie(data, idea, given, asker);
        return {id, shown: true, ...afterwards(idea, data, asker), ...(!written && {next: 'What came out of it belongs into the document too: "brief", "sections", "decided", with "changed" in a sentence'})};
      });
      const {subject: key} = (await snapshot()).ideas[id];
      if (key && flat(text)) await subjects.answered(key, text);
      return done;
    },
    ideaMove: async ({from, id, stage: to, until, when, why, projects: names, split, ...given}, asker) => {
      const theirs_ = await theirWords(given, asker, from);
      if (split !== undefined) return change(data => parted(data, theirs(data, id, asker), split));
      // "go" is what they say; inside it is the stage of a yes.
      to = to === 'go' ? 'yes' : to;
      if (!Object.hasOwn(STAGES, to ?? '')) throw new Error(`"stage" is one of: ${Object.keys(STAGES).join(', ').replace('yes', 'go')}`);
      let passed;
      const known = await change(data => {
        const idea = theirs(data, id, asker);
        const agreed = AGREED.has(idea.stage);
        // Only they decide, and only they take it back. The lead may withdraw what it had proposed itself.
        const decided = agreed || (choiceOf(idea)?.to === idea.stage);
        const needsWords = AGREED.has(to) ? to === 'yes' && !agreed : decided || (['no', 'later'].includes(to) && idea.by === 'owner');
        if (refused(idea) && !theirs_ && to !== 'no') throw new Error(`${OWNER} said no to this. Only their own words bring it back`);
        if (needsWords && !theirs_) throw new Error(`That is ${OWNER}'s to say: give their "words" from this chat, or let them tap it`);
        if (['trying', 'live'].includes(to) && !agreed) throw new Error(`${OWNER} has not said go to this yet`);
        if (['trying', 'live'].includes(to) && idea.requests.length) throw new Error('How far it is follows from its request by itself');
        if (theirs_) speak(idea, {by: 'owner', text: theirs_.text, chat: true, ...(to === 'yes' && {yes: true})});
        const wanted = names === undefined ? undefined : within(asker, projectsOf(names));
        // What they agreed to for certain projects is no yes for another one.
        if (agreed && wanted && !theirs_ && !anywhere(idea)) throw new Error(`${OWNER} said go to it for ${idea.projects.join(' and ')}. For more give their "words"`);
        if (to === 'yes') within(asker, wanted ?? idea.projects);
        if (to === idea.stage && to === 'no') throw new Error('It is put away already');
        if (wanted) idea.projects = wanted;
        if (['no', 'later', 'new', 'talking'].includes(to) && idea.requests.length) throw new Error('It is work already: say it at its request, with `huskyline requestSet`');
        const at = until === undefined ? undefined : Date.parse(until);
        if (until !== undefined && !(at > now())) throw new Error('"until" is a day to come');
        // This is their last word: no tap from before it is told or undone any more.
        delete idea.undo;
        data.outbox = data.outbox.filter(e => !(e.idea === id && ['no', 'later', 'back'].includes(e.kind) && !e.sent));
        if (!AGREED.has(to)) noYes(data, idea);
        else if (to === 'yes' && (!idea.requests.length || wanted)) {
          // Kept with the yes itself, so that no request is lost when something fails right here.
          const waiting = data.outbox.find(e => e.idea === id && e.kind === 'yes' && !e.requests) ?? tellLead(data, idea, 'yes');
          waiting.after = now();
          passed = waiting.n;
        }
        if (to === 'yes' && agreed) return structuredClone(idea);
        stage(idea, to);
        delete idea.later;
        delete idea.answeredNo;
        const reason = why ? line(why, 'why', LIMITS.why) : undefined;
        // What the lead takes back itself says nothing about what they want.
        if (['yes', 'no', 'later'].includes(to) && theirs_) choose(idea, to, {why: reason ?? theirs_.text, words: theirs_.text});
        else moved(idea);
        if (to === 'later') idea.later = {...(at && {until: at}), ...(when && {when: line(when, 'when', LIMITS.why)})};
        if (['yes', 'no', 'later'].includes(to)) answered(idea);
        note(idea, theirs_ ? 'owner' : 'lead', {new: 'It stands as new again.', talking: 'It is being talked about again.', yes: 'You said go.', trying: 'It is being built now.', live: 'It is finished.', later: 'It was put off.', no: 'It was put away.'}[to]);
        return structuredClone(idea);
      });
      if (to !== 'yes') return brief(known);
      await makeRequests({entry: passed, asker: asker.id});
      const idea = (await snapshot()).ideas[id];
      const made = idea.requests;
      if (!made.length) return {...brief(idea), next: 'Its request could not be made just now. It is tried again by itself, and you hear of it'};
      const says = [];
      for (const r of made) says.push((level[await levelOf(r.project).catch(() => 'ask')] ?? level.ask)(r.project));
      return {...brief(idea), requests: made, may: `${PERMITS} ${says.join(' ')}`, next: `Write the r-… number and “Read ${documentFile(id)} first” into every order for it`};
    },
    /** What was written down as undecided before there was this place. Once, and only by the main lead. */
    ideasFill: async ({folder: from, ideas: given_}, asker) => {
      if (!isMain(asker)) throw new Error('Only the main lead fills it');
      const names = given_ ? [] : (await readdir(expand(from ?? ''))).filter(n => n.endsWith('.json')).sort();
      const ideas = given_ ?? (await Promise.all(names.map(n => readJsonFile(join(expand(from), n)))));
      if (!Array.isArray(ideas) || !ideas.length || ideas.length > FIRST_FILL) throw new Error(`Give "folder", with a file for each, up to ${FIRST_FILL}`);
      return change(async data => {
        const ties_ = [];
        if (data.filled) throw new Error('It was filled already. `huskyline idea` writes down one more');
        const made = [];
        for (const {title, projects: names, words: theirs_, at, ...given} of ideas) {
          const called = line(title, 'title', LIMITS.title);
          if (!called || twin(data, called)) throw new Error(called ? `“${called}” is there twice` : 'Each needs a "title"');
          const idea = blank({title: called, projects: projectsOf(names), by: theirs_ ? 'owner' : 'lead', words: theirs_ ? [{at: Date.parse(at) || now(), text: safe(flat(theirs_))}] : []});
          position(given.position);
          await update(idea, {...given, decided: undefined, changed: 'The lead wrote it down.', rank: given.rank ?? made.length + 1}, asker);
          idea.filled = true;
          data.ideas[idea.id] = idea;
          ties_.push([idea, given.links ?? []]);
          made.push(brief(idea));
        }
        // In a first fill they are named by their titles, as none has a number yet.
        for (const [idea, links] of ties_) tie(data, idea, {links: links.map(l => ({...l, to: Object.values(data.ideas).find(i => i.title === flat(l.to))?.id ?? l.to}))}, asker);
        data.filled = now();
        return {ideas: made};
      });
    },
  };

  /** What their choices say, in a few lines the lead writes and they may correct. Without text: the text, and what it is made of. */
  methods.ideasLearned = async ({text}, asker) => {
    if (!isMain(asker)) throw new Error('Only the main lead writes that');
    if (text === undefined) {
      const data = await snapshot();
      return {text: data.learned?.text ?? '', choices: lastChoices(data).slice(0, 40).map(c => ({idea: c.title, id: c.id, chose: c.to, why: c.why, at: day(c.at)})), corrections: (data.corrections ?? []).slice(-10).map(c => c.text)};
    }
    const written = markdown(text, 'text');
    if (!written || written.length > LIMITS.learned) throw new Error(`Write it in a few short lines, under ${LIMITS.learned} characters`);
    return change(data => {
      if (data.learned) (data.learnedBefore ??= []).push(data.learned);
      data.learned = {text: written, at: now()};
      return {written: true, note: `${OWNER} sees it on the Ideas page and can correct it`};
    });
  };

  /** One idea goes on inside another. Both keep all they have. */
  const join_ = (data, idea, other) => {
    if (other.id === idea.id) throw new Error('An idea cannot be joined to itself');
    for (const i of [idea, other]) if (i.into) throw new Error(`${i.id} goes on in ${goesOnIn(data, i).id} already`);
    if (other.requests.length) throw new Error(`${other.id} is work already`);
    other.into = idea.id;
    if (!idea.requests.length && !AGREED.has(idea.stage)) idea.projects = both(idea.projects, other.projects);
    note(idea, 'lead', `“${other.title}” was joined to this.`);
  };
  /** Takes apart what was joined by mistake: an idea, or words that were put here because they looked the same. */
  const parted = (data, idea, what) => {
    if (ID.test(what) && data.ideas[what]?.into === idea.id) {
      delete data.ideas[what].into;
      return {apart: brief(data.ideas[what])};
    }
    const at = idea.talk.findIndex(t => t.id === what && t.joined);
    if (at < 0) throw new Error(`Nothing called ${what} was joined to it`);
    const [t] = idea.talk.splice(at, 1);
    idea.words = idea.words.filter(w => w.text !== t.text);
    const own = blank({title: cut(flat(t.text).split(/(?<=[.!?])\s/)[0], LIMITS.title), projects: idea.projects, by: 'owner', words: [{at: t.at, text: t.text}]});
    if (!idea.requests.length) idea.projects = t.was ?? idea.projects;
    own.asks = now();
    note(own, 'owner', 'You wrote it down.');
    data.ideas[own.id] = own;
    if (!idea.talk.some(x => x.by === 'owner' && x.at >= idea.asks)) answered(idea);
    return {apart: brief(own)};
  };

  return {
    methods, taps, view, one, tick, unheard, goOn,
    /** It is an idea alone again. The subject stays, with what was said there. */
    goAlone: id => change(data => {
      const idea = find(data, id);
      delete idea.subject;
      note(idea, 'lead', 'It is an idea of its own again.');
    }),
    /** Those that go on in a subject, by its key, with all that stands in it as well. */
    inSubjects: async () => {
      const found = new Map();
      for (const i of Object.values((await snapshot()).ideas)) if (i.subject && !i.into) {
        found.set(i.subject, [...(found.get(i.subject) ?? []), {
          id: i.id, title: i.title, at: i.talk.at(-1)?.at ?? i.made, talk: i.talk.map(({id, by, text, at}) => ({id, by, text, at})), seenAt: i.seenAt ?? 0, waits: Boolean(i.asks),
          decided: i.decided ?? [], files: i.files.map(f => f.id), requests: i.requests.map(r => r.id), document: documentFile(i.id),
        }]);
      }
      return found;
    },
    redraw,
    /** The lead answered in the subject what they had asked here. What it has not heard of yet still waits. */
    answeredIn: async key => {
      await change(data => {
        for (const i of Object.values(data.ideas)) if (i.subject === key && !data.outbox.some(e => e.idea === i.id)) answered(i);
      });
      await redraw(key);
    },
    /** For `huskyline now`: what the lead still owes an answer, and nothing when all is said. */
    waiting: async asker => Object.values((await snapshot()).ideas).filter(i => i.asks && sees(asker, i)).map(i => ({id: i.id, title: i.title, waitsSince: new Date(i.asks).toISOString()})),
    /** Why an order may not go out: it is for something they turned down, or it does not name the document of its idea. Or nothing. */
    hindered: async texts => {
      const data = await snapshot();
      for (const idea of Object.values(data.ideas)) {
        if (refused(idea) && texts.some(t => t.includes(idea.id))) return `${OWNER} said no to “${idea.title}” (${idea.id}). Nothing of it is built or tried, under no other name either, until they bring it back themselves.`;
        const order = idea.requests.length && texts.find(t => idea.requests.some(r => t.includes(r.id)) && !t.includes(`${idea.id}.md`));
        if (order) return `This is for the idea “${idea.title}”, and whoever works on it needs all of it. Nothing was started: write “Read ${documentFile(idea.id)} first.” into the task, and order it again.`;
      }
      return null;
    },
  };
};
