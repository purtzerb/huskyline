import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {readJsonFile, writePrivate} from './files.mjs';
import {withLock} from './sync.mjs';
import {isHealth, isMoney} from './private.mjs';
import {ALL, pageProjects, unsafe} from './records.mjs';
import {likeness, SAME} from './sync-read.mjs';
import {DATA_DIR, OWNER, ROOT} from './util.mjs';

/**
 * What one lead learned, for all of them: what happened, the rule in one sentence, and where it holds. It is shown word for
 * word to every lead and to agents, so it never says anything private. Beside them stands how the owner wants things done, in one
 * place for all: a sentence with their words, undone by taking it back.
 */

const WB = `node ${ROOT}/src/cli.mjs`;
export const LESSONS_TITLE = '# Lessons';
/** Characters that always stand in front of a lead. Of the others only the number is said. */
const ROOM = 3200;
const FOR_AGENT = 5;
/** Why the owner is not there, or what goes on at home, is for the main lead alone. */
const PERSONAL = /\b(?:divorce|doctor|dentist|hospital|clinic|therap\w+|surgery|pregnan\w+|funeral|wife|husband|marriage|custody|family|mother|father|parents?|kids?|(?:his|my|own) (?:lawyer|attorney|health|loan|mortgage))\b/i;
const flat = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
const day = at => new Date(at).toLocaleDateString('en-CA');

/** The kinds of work a lesson may be for, and how an order for such work speaks. */
export const WORK = {
  release: /\b(?:releas|deploy|ship|store build|ota|rollout|production|promote)/i,
  tests: /\b(?:test|flak|suite|coverage|gate|lint)/i,
  git: /\b(?:commit|worktree|branch|merge|rebase|git)\b/i,
  browser: /\b(?:browser|website|web page|chrome|console|dashboard|sign[- ]?in|log[- ]?in|form)\b/i,
  apps: /\b(?:mac app|simulator|finder|window|working ?hours|app store connect|screenshot)/i,
  data: /\b(?:mongo|postgres|database|migration|query|user data|backup|restore)/i,
  machines: /\b(?:gpu|docker|ssh|server|ram|cpu|disk|tailscale)\b/i,
  writing: /\b(?:email|mail|letter|text for|wording|post|slack message|report|handbook)\b/i,
  models: /\b(?:claude|gemini|grok|gpt|sonnet|haiku|opus|prompt|token|usage)\b/i,
  screens: /\b(?:screen|design|button|layout|ui|ux|pane|css|look of)\b/i,
};

export const createLessons = ({folder = DATA_DIR, projects = pageProjects, now = Date.now} = {}) => {
  const file = join(folder, 'lessons.json');
  const all = () => readJsonFile(file, []);
  // Several programs save here, each `huskyline` being one of its own.
  const change = async work => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await withLock(join(folder, 'lessons'), async () => {
          const list = await all();
          const result = await work(list);
          await writePrivate(file, list);
          return result;
        });
      } catch (error) {
        if (!/already running/.test(error.message) || attempt === 40) throw error;
        await sleep(100);
      }
    }
  };
  const names = () => projects().map(p => p.name);
  const placeOf = given => {
    const name = [ALL, ...names()].find(n => n.toLowerCase() === flat(given ?? ALL).toLowerCase());
    if (!name) throw new Error(`"where" is ${ALL} or one of: ${names().join(', ')}`);
    return name;
  };
  const said = (name, value, most) => {
    const text = flat(value);
    if (!text) throw new Error(`Say "${name}"`);
    if (text.length > most) throw new Error(`Keep "${name}" under ${most} characters`);
    if (unsafe(text) || isMoney(text) || isHealth(text) || PERSONAL.test(text)) throw new Error(`"${name}" looks like it holds something private. Every lead and agent reads it word for word: say what to do, and leave out why`);
    return text;
  };
  const holds = l => !l.replacedBy && !l.undone;
  const isWish = l => l.kind === 'preference';
  const open = (l, name) => !isWish(l) && l.where === ALL && holds(l) && !l.looked?.[name];

  /**
   * Saves one: {rule, happened, where, for, source, replaces}. With "id" and "again" the mistake it was to prevent came back;
   * with "id", "project" and "found" somebody looked whether the same fault is in that project.
   */
  const lesson = async ({id, again, project, found, rule, happened, where, for: kinds = [], source, replaces, from} = {}) => {
    if (id !== undefined) {
      return change(list => {
        const l = list.find(x => x.id === id);
        if (!l) throw new Error(`No lesson is called ${id}: \`huskyline lessons\` lists them`);
        if (again) {
          l.back.push({at: now(), what: said('again', again, 300), ...(project && {project: placeOf(project)})});
          return {id, cameBack: l.back.length, ...(l.back.length > 1 && {next: 'A rule that is broken again is not enough: build something that prevents it'})};
        }
        const name = placeOf(project);
        l.looked = {...l.looked, [name]: {at: now(), found: said('found', found, 400)}};
        return {id, stillToLook: names().filter(n => open(l, n))};
      });
    }
    const text = said('rule', rule, 260);
    const story = said('happened', happened, 500);
    const place = placeOf(where);
    const from_ = said('source', source, 200);
    for (const k of kinds) if (!WORK[k]) throw new Error(`"for" is a list of: ${Object.keys(WORK).join(', ')}`);
    const older = [replaces ?? []].flat();
    return change(list => {
      for (const o of older) if (!list.some(l => l.id === o && holds(l) && !isWish(l))) throw new Error(`No lesson that holds is called ${o}`);
      const rest = list.filter(l => holds(l) && !isWish(l) && !older.includes(l.id));
      const same = rest.find(l => likeness(l.rule, text) >= SAME && [ALL, place].includes(l.where));
      if (same) {
        // The rule was there already, so the mistake came back.
        same.back.push({at: now(), what: story, ...(place !== ALL && {project: place})});
        return {id: same.id, already: same.rule, cameBack: same.back.length};
      }
      const made = {id: `les-${createHash('sha256').update(`${place}\n${text.toLowerCase()}`).digest('hex').slice(0, 7)}`, rule: text, happened: story, where: place, for: kinds, source: from_, at: now(), ...(from && {from}), back: [], ...(older.length && {replaces: older})};
      list.push(made);
      for (const o of older) list.find(l => l.id === o).replacedBy = made.id;
      const alike = rest.filter(l => likeness(l.rule, text) > 0.45).slice(0, 4).map(l => `${l.id}: ${l.rule}`);
      return {
        id: made.id, ...(alike.length && {alike, note: 'If one of these says the same, save one sentence for both with "replaces"'}),
        ...(place === ALL && {next: `Is the same fault in the others? Each lead is asked for its own: ${names().join(', ')}. Note it with '{"id":"${made.id}","project":"…","found":"…"}'`}),
      };
    });
  };

  const lessons = async ({find, project, id, all: old = false} = {}) => {
    const list = await all();
    if (id !== undefined) return list.find(l => l.id === id) ?? Promise.reject(new Error(`No lesson is called ${id}`));
    const place = project === undefined ? null : placeOf(project);
    const words = flat(find).toLowerCase().split(' ').filter(Boolean);
    const found = list.filter(l => !isWish(l) && (old || words.length || holds(l)) && (!place || [ALL, place].includes(l.where)) && words.every(w => JSON.stringify([l.rule, l.happened, l.for, l.where]).toLowerCase().includes(w)));
    return {lessons: found.sort((a, b) => b.at - a.at)};
  };

  /**
   * How the owner wants something done: `text` one sentence, `words` their own. What said it before is replaced: the one in `replaces`,
   * or one in nearly the same words.
   */
  const prefer = async ({text, words, where, replaces, source = OWNER, from} = {}) => {
    const sentence = said('text', text, 260);
    const own = said('words', words, 400);
    const place = placeOf(where);
    return change(list => {
      const now_ = list.filter(l => isWish(l) && holds(l));
      const old = replaces ? now_.find(l => l.id === replaces) : now_.find(l => l.where === place && likeness(l.rule, sentence) >= SAME);
      if (replaces && !old) throw new Error(`No preference that holds is called ${replaces}`);
      if (old?.rule === sentence) return {id: old.id, already: true};
      const made = {id: `pref-${createHash('sha256').update(`${sentence}\n${now()}`).digest('hex').slice(0, 7)}`, kind: 'preference', rule: sentence, words: own, where: place, for: [], source, at: now(), back: [], ...(from && {from}), ...(old && {replaces: [old.id]})};
      list.push(made);
      if (old) old.replacedBy = made.id;
      const alike = now_.filter(l => l !== old && likeness(l.rule, sentence) > 0.45).map(l => `${l.id}: ${l.rule}`);
      return {id: made.id, ...(old && {replaced: old.rule}), ...(alike.length && {alike, note: 'If one of these is over with this, say it again with "replaces"'})};
    });
  };
  /** `words` are their own; whoever hands these on beyond the main lead and themselves leaves them out. */
  const preferences = async () => {
    const list = await all();
    return list.filter(l => isWish(l) && holds(l)).sort((a, b) => b.at - a.at).map(l => {
      const old = list.find(o => l.replaces?.includes(o.id));
      return {id: l.id, text: l.rule, words: l.words, at: l.at, where: l.where, replaced: old ? {text: old.rule, at: old.at} : null};
    });
  };
  /** Takes one back, without an id the last. What it had replaced holds again. */
  const undo = ({id} = {}) => change(list => {
    const wish = id === undefined ? list.filter(l => isWish(l) && holds(l)).sort((a, b) => a.at - b.at).at(-1) : list.find(l => l.id === id && isWish(l) && holds(l));
    if (!wish) throw new Error('There is no such preference to undo');
    wish.undone = now();
    const old = list.find(l => l.id === wish.replaces?.[0]);
    if (old) delete old.replacedBy;
    return {id: wish.id, undone: wish.rule, back: old?.rule ?? null};
  });

  /** What broke the rule again counts most, then what is new. */
  const weight = l => (isWish(l) ? 100 : 0) + l.back.length * 3 + Math.exp(-(now() - Math.max(l.at, ...l.back.map(b => b.at))) / (45 * 86_400_000));
  const line = l => `- ${isWish(l) ? `${OWNER} wants: ` : ''}${l.where === ALL ? '' : `${l.where}: `}${l.rule}${l.back.length ? ` (happened again ${l.back.length === 1 ? 'since' : `${l.back.length} times`})` : ''} [${l.id}]`;

  /**
   * What a chat has not been given yet, or ''. `told`: all it was given since it last lost its view. `lead`: a lead gets the
   * rules of its `projects` (null: of all) and those for everybody; an agent those that fit its order, `prompt`.
   */
  const update = async ({told = '', lead = false, projects: own = null, prompt = ''} = {}) => {
    const list = (await all()).filter(holds);
    const mine = list.filter(l => l.where === ALL || !own || own.includes(l.where)).sort((a, b) => weight(b) - weight(a));
    if (!lead) {
      const kinds = Object.keys(WORK).filter(k => WORK[k].test(prompt));
      const fitting = mine.filter(l => l.for.some(k => kinds.includes(k)) && !told.includes(l.id)).slice(0, FOR_AGENT);
      return fitting.length ? [`${LESSONS_TITLE} from earlier work that fit yours`, ...fitting.map(line)].join('\n') : '';
    }
    const first = !told.includes(LESSONS_TITLE);
    const shown = [];
    let room = ROOM;
    for (const l of mine) {
      if (told.includes(l.id)) continue;
      // Once the chat has the list, only what is newer comes along. What did not fit then is searched for.
      if (!first && l.at < now() - 86_400_000 * 7) continue;
      const text = line(l);
      if (text.length > room) break;
      room -= text.length + 1;
      shown.push(l);
    }
    if (!shown.length) return '';
    const look = own ? shown.filter(l => own.some(n => open(l, n))) : [];
    return [
      first ? `${LESSONS_TITLE}: what one lead learned holds for all` : `${LESSONS_TITLE}, new since you began`,
      ...shown.map(line),
      ...(first && shown.length < mine.length ? [`- ${mine.length - shown.length} more: \`${WB} lessons '{"find":"words"}'\``] : []),
      ...(look.length ? [`Is the same fault in ${own.join(' or ')}? Not looked at yet: ${look.map(l => l.id).join(', ')}. When there is time, have it checked and note it: \`${WB} lesson '{"id":"les-…","project":"${own[0]}","found":"…"}'\`.`] : []),
      ...(first ? [`Corrected by ${OWNER}, or something failed and is solved? Save it: \`${WB} lesson '{"rule":"one sentence","happened":"…","source":"…","for":["tests"]}'\`, with "where" only when it holds in one project alone. How they want something done, also said in passing: \`${WB} prefer '{"text":"one sentence","words":"their words"}'\`; "undo that": \`${WB} undo\`.`] : []),
    ].join('\n');
  };

  /** For the scorecard: whether mistakes came back. */
  const week = async (days = 7) => {
    const since = now() - days * 86_400_000;
    const list = await all();
    const back = list.flatMap(l => l.back.filter(b => b.at > since).map(b => ({l, b})));
    return {learned: list.filter(l => l.at > since && !isWish(l)).length, cameBack: back.map(({l, b}) => `${l.rule} (${day(b.at)}${b.project ? `, ${b.project}` : ''}: ${b.what})`)};
  };

  return {lesson, lessons, prefer, preferences, undo, update, week};
};
