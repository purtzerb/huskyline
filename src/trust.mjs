import {createHash, randomUUID, verify} from 'node:crypto';
import {closeSync, existsSync, openSync, readSync, realpathSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {covers as leadCovers, leadById} from './lead.mjs';
import {askQuestion, givesLeave, goQuestion, isCard, leaveQuestion, leaveTakenBack, letsRun, goesTo, PLAIN, readGo, readTurns, runQuestion, tookBack, turnOf, turnWith, undoes} from './own-words.mjs';
import {shipsIn} from './ship-words.mjs';
import {createShips} from './ships.mjs';
import {DATA_DIR, git, loadConfig, ROOT} from './util.mjs';

/**
 * What each project may do without asking, and every yes that was given. A level is `prepare` (build and test, nothing leaves
 * this Mac), `ask` (live only after a yes for exactly that commit) or `trust` (the lead releases by itself). `ask` also says
 * whether a staging server many people use is `free`. A project nobody set is on `ask`, staging included.
 *
 * All of it is in `trust.json`: how each project stands, how it came to that with the words that were said, the yeses, and what
 * went out without one. The words are looked up in the chat's own file (own-words.mjs) and never taken from who runs this.
 */

const WB = `node ${ROOT}/src/cli.mjs`;
const LEVELS = ['prepare', 'ask', 'trust'];
const DAY = 86_400_000;
/** One yes is one run of a command, or one release of a commit to one place. Several checks look at each, a release script for longer. */
const ONE_RUN = 2 * 60_000;
const ONE_RELEASE = 3 * 60 * 60_000;
/** A yes for a command that names no commit counts this long. */
const COMMAND_LASTS = 60 * 60_000;
export const ALWAYS = 'spending money, messages to people, changing or deleting user data, passwords and keys, and making something public';
const START = {level: 'ask', staging: 'ask', alone: []};
/** Small kinds of change that may go by themselves in a project on `ask`, once that was agreed. */
export const KINDS = {texts: 'changes of wording', look: 'small changes of how something looks', fix: 'small fixes'};
const IN_A_ROW = 5;
const SMALL = {files: 10, lines: 200};
const TOUCHY = /migrat|schema|auth|login|password|session|payment|billing|invoice|stripe|checkout|price|pricing|payout|permission|secret|\.env|docker|workflows?\/|\.ya?ml$|package(?:-lock)?\.json$|\.lock$|gemfile/i;
const BACK_FOR = 7 * DAY;

const flat = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
/** Letter for letter: a line break can make a command of what was a remark. */
const marked = command => createHash('sha256').update(String(command ?? '').trim()).digest('hex');
const looser = (a, b) => LEVELS.indexOf(a.level) > LEVELS.indexOf(b.level) || (a.staging === 'free' && b.staging !== 'free') || a.alone.some(k => !b.alone.includes(k));
const short = commit => commit?.slice(0, 8);
/** A yes for a command is only for what takes no commit along, or the next commit would go out with it. */
const takesCommit = ship => ship.act === 'push' || (ship.act !== 'always' && Boolean(ship.ref || ship.tree));
/** Whether something could go out from now on that could not before, or not without a yes for it. That takes as much as a yes does. */
const frees = (a, b) => b.level !== 'trust' && (a.level === 'trust' || (b.level === 'prepare' && a.level !== 'prepare') || (a.staging === 'free' && b.staging !== 'free') || a.alone.some(k => !b.alone.includes(k)));
/** Which chat runs this, from what both harnesses give their commands. An agent belongs to the chat that started it. */
export const whoRuns = (env = process.env) => {
  if (env.CLAUDE_CODE_SESSION_ID) return {agent: 'Claude', id: env.CLAUDE_CODE_SESSION_ID, main: true};
  return ompChat(env.PI_SESSION_FILE) ?? (env.PI_SESSION_ID ? {agent: 'omp', id: env.PI_SESSION_ID, main: false} : null);
};
/**
 * A chat of omp's by its own file. Which chat that is, the file says itself, at the place where it really lies: a link or a copy under
 * another name is nobody's. Whoever may set the environment can still name another chat's file; that it was typed there stays true.
 */
export const ompChat = file => {
  const real = path => (path && existsSync(path) ? realpathSync(path) : path);
  const [, folder, id, below] = /^(.*_([\da-f-]{36}))(?:\.jsonl|(\/.*))$/.exec(real(file) ?? '') ?? [];
  if (!id) return null;
  const whole = `${folder}.jsonl`;
  // A chat that has just begun has no file yet, and nobody has typed anything in it.
  if (existsSync(whole) && (real(whole) !== whole || idIn(whole) !== id)) return null;
  return {agent: 'omp', id, main: !below, file: whole};
};
const HEAD = 64 * 1024;
const idIn = file => {
  const handle = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(HEAD);
    const line = buffer.toString('utf8', 0, readSync(handle, buffer, 0, HEAD, 0)).split('\n').find(l => l.startsWith('{"type":"session"'));
    return line && JSON.parse(line).id;
  } catch {
    return undefined;
  } finally {
    closeSync(handle);
  }
};

export const createTrust = ({folder = DATA_DIR, areas = loadConfig, now = Date.now, turns = readTurns, leadBy = leadById, ships = () => createShips({areas: areas()}), needs = () => readJsonFile(join(folder, 'needs.json'), {items: []})} = {}) => {
  const file = join(folder, 'trust.json');
  /** The lead this chat or its agents belong to, when that project is its to release. */
  const leadFor = async (who, project) => {
    const lead = who && (await leadBy(who.id));
    return lead && leadCovers(lead, project) ? lead : undefined;
  };
  const read = async () => ({projects: {}, history: [], yeses: [], alone: [], bad: [], asked: [], stopped: 0, key: null, ...(await readJsonFile(file, {}))});
  let last = Promise.resolve();
  /** One change at a time, also between the server and the programs that chats run. */
  const change = work => {
    const done = last.then(async () => {
      const {withLock} = await import('./sync.mjs');
      const inside = async () => {
        const state = await read();
        const result = await work(state);
        for (const [list, most] of [['history', 300], ['yeses', 400], ['alone', 400], ['bad', 50]]) state[list] = state[list].slice(-most);
        await mkdir(folder, {recursive: true, mode: 0o700});
        await writePrivate(file, state);
        await tellGuard(state).catch(error => console.error(`Permissions: the guard was not told: ${error.message}`));
        return result;
      };
      for (let tries = 0; ; tries++) {
        try {
          return await withLock(join(folder, 'trust-lock'), inside);
        } catch (error) {
          if (tries > 40 || !/already running/.test(error.message)) throw error;
          await new Promise(r => setTimeout(r, 50));
        }
      }
    });
    last = done.catch(() => {});
    return done;
  };

  /** What the guard goes by while the check itself cannot run: see guard/guard.mjs. Only where it was set up. */
  const tellGuard = async state_ => {
    const place = join(folder, 'guard');
    if (!existsSync(place)) return;
    const state = state_ ?? (await read());
    const {known} = ships();
    await writePrivate(join(place, 'levels.json'), areas().map(a => ({
      name: a.name, level: standing(state, a.name).level, folders: [...a.folders, ...a.repos], repos: known(a.name), hosts: a.ships?.hosts ?? [], branches: (a.branches ?? []).flatMap(b => [b.live, b.next]).filter(Boolean).map(b => b.replace(/^origin\//, '')),
    })));
  };
  const standing = (state, project) => {
    const {until, then, ...own} = {...START, ...state.projects[project]};
    return until && now() >= until ? {...START, ...then} : {...own, ...(until && {until, then})};
  };
  const named = given => {
    const names = [...areas().map(a => a.name), 'Huskyline'];
    const name = names.find(n => n.toLowerCase() === flat(given).toLowerCase());
    // A repo of no project is called by its address, which cannot be mistaken for one.
    if (!name && !/^[\w.-]+\/[\w.-]+$/.test(flat(given))) throw new Error(`The project is one of: ${names.join(', ')}. A repo of none is "owner/repo"`);
    return name ?? flat(given).toLowerCase();
  };

  /** Where these words were typed in the chat that runs this, or an error that says what to do. */
  const said = async (words, who, {after = 0, whole = true, project} = {}) => {
    if (!who?.main) throw new Error('Only the chat itself records what was said to it, not an agent. Tell the lead.');
    const all = await turns(who).catch(error => {
      throw new Error(`This chat's own file could not be read (${error.message}), so nobody can tell what was typed here`);
    });
    const turn = (whole ? turnOf : turnWith)(all.filter(t => t.at > after), words);
    if (!turn) throw new Error('These words were not typed in this chat, or not since the last change. Give the whole message, word for word. What was pasted, quoted, or came from another chat, a routine or a mail does not count. A yes on the Chat page is a tap on its card, which you use with "need".');
    return {...turn, back: whole ? tookBack(all, turn.at) : leaveTakenBack(all, turn.at, project)};
  };

  /**
   * Sets a project: {project, level, staging, alone, words}. Tighter works at once and from anywhere. Looser needs the words
   * that were typed for it in the lead's own chat after the last change; `tap` is a tap in the pane, which any program with its key could
   * send. So where something could then go out without a yes, `proof(sentence)` has to find that it was their phone or their finger.
   */
  const set = async ({project: given, level, staging, alone, words}, {who, tap = false, proof, by, undoing = false} = {}) => {
    const project = named(given);
    if (level !== undefined && !LEVELS.includes(level)) throw new Error(`"level" is one of: ${LEVELS.join(', ')}`);
    if (staging !== undefined && !['ask', 'free'].includes(staging)) throw new Error('"staging" is "ask" or "free"');
    for (const kind of [alone ?? []].flat()) if (!Object.hasOwn(KINDS, kind)) throw new Error(`"alone" is one or several of: ${Object.keys(KINDS).join(', ')}, or [] for none`);
    const before = standing(await read(), project);
    const {level: l, staging: s, alone: a} = before;
    const wanted = {level: level ?? l, staging: staging ?? s, alone: alone === undefined ? a : [alone].flat()};
    let record = {by: by ?? (tap ? 'tap' : 'chat')};
    if (looser(wanted, before) && !tap) {
      if (!(await leadFor(who, project))) throw new Error(`Only the lead of ${project} gives it more freedom, after it was told to. Tell the lead.`);
      const {history} = await read();
      const turn = await said(words, who, {after: history.findLast(h => h.project === project)?.at ?? 0, whole: false, project});
      const kinds = wanted.alone.filter(k => !before.alone.includes(k));
      const question = wanted.level === 'trust' && before.level !== 'trust' ? leaveQuestion({project, to: 'live'}) : wanted.level !== before.level ? askQuestion(project)
        : kinds.length ? leaveQuestion({project, what: kinds.map(k => KINDS[k]).join(' and '), to: 'live'}) : leaveQuestion({project, to: 'staging'});
      const several = [wanted.level !== before.level, kinds.length > 0, wanted.staging !== before.staging && wanted.level !== 'trust'].filter(Boolean).length > 1;
      if (several) throw new Error('Change one thing at a time: each needs an answer of its own');
      const others = areas().map(a => a.name).filter(n => n !== project);
      // A sentence in free words is only ever taken for releasing by itself.
      if (!(undoing && undoes(turn, sentence(project, before))) && !givesLeave(turn, words, {project, others, question, inWords: wanted.level === 'trust'})) {
        throw new Error(`These words do not clearly give ${project} that freedom. End your next message with exactly this question, and use the answer:\n${question}`);
      }
      if (turn.back) throw new Error('A message since then sounds as if that was taken back. Ask again.');
      record = {...record, words: flat(words), chat: who.id, saidAt: turn.at};
    } else if (tap && frees(wanted, before)) {
      const by_ = await proof?.(sentence(project, wanted));
      if (!by_) throw new Error('This lets something go out without asking you. Tap it on your phone, or confirm it with your finger on the Mac.');
      record = {...record, proof: by_};
    } else if (words) record = {...record, words: flat(words).slice(0, 500), chat: who?.id};
    // Nothing new is no step that could be undone.
    if (JSON.stringify(wanted) === JSON.stringify({level: l, staging: s, alone: a}) && !before.until) return {project, ...wanted, at: before.at, says: sentence(project, wanted)};
    return change(state => {
      const at = now();
      state.history.push({project, before: standing(state, project), after: wanted, at, ...record});
      state.projects[project] = {...wanted, at};
      return {project, ...wanted, at, says: sentence(project, wanted)};
    });
  };

  /** Takes the last change of a project back. That gives more freedom again only by a tap or with words, as `set` does. */
  const undo = async ({project: given, at, words}, about = {}) => {
    const project = named(given);
    const {history} = await read();
    const change_ = history.findLast(h => h.project === project);
    if (!change_ || (at && change_.at !== at)) throw new Error('This was changed again since');
    const {until, then, ...back} = change_.before;
    const result = await set({project, ...back, words}, {...about, undoing: true});
    // For a week, and then as before: that goes on where it was.
    if (until > now()) await change(state => Object.assign(state.projects[project], {until, then}));
    return result;
  };

  /** Refuses where a card does not let its commit go. */
  const cardGoes = (covers, to) => {
    const target = covers.command ? null : goesTo(covers);
    if (!target?.includes(to === 'live' ? 'production' : 'staging')) throw new Error(target ? `That card is for ${target} only` : 'That card does not say clearly where it goes. Make a new one, with "target":"production", "staging" or "staging and production"');
  };
  /** Whether a yes holds for what is to go out. One from a card is worth only what its item still says. */
  const covers = async (yes, ship, project, who, command, chat, stopped = 0) => {
    // What they said yes to before they wrote "stop" on the Chat page needs a new one.
    if (yes.void || yes.project !== project || (yes.saidAt ?? yes.at) <= stopped) return false;
    const mine = yes.by === 'chat' ? yes.chat === who?.id : Boolean(await leadFor(who, project));
    if (!mine) return false;
    if ((ship.rewrites || ship.behind) && !yes.rewrites) return false;
    if (yes.command) {
      if (!command || yes.command !== marked(command) || now() - yes.at >= COMMAND_LASTS || now() - (yes.usedAt ?? now()) > ONE_RUN) return false;
      if (yes.by === 'page') return pageHolds(yes, await leadFor(who, project));
      return yes.by === 'touch' ? yes.command === marked(yes.runs) && cardHolds(yes, await leadFor(who, project)) : stillMeant(yes, chat);
    }
    if (!yes.commit || yes.commit !== ship.commit || ship.deletes || ship.act === 'always') return false;
    if ((yes.to !== 'live' && ship.to !== 'staging') || now() - ((yes.uses ? yes.uses[ship.to] : yes.usedAt) ?? now()) > ONE_RELEASE) return false;
    if (yes.by === 'page') return pageHolds(yes, await leadFor(who, project));
    return yes.by === 'touch' ? cardHolds(yes, await leadFor(who, project)) : stillMeant(yes, chat);
  };
  /**
   * Whether a card holds a plain Yes that was tapped in Tern and counts by itself (needs.mjs), with the time for Undo over. It is as
   * safe as the list's own file, no more: whoever can write that as this user could write this record too.
   */
  const countedYes = (item, lead) => Boolean(item && item.kind === 'approval' && item.status !== 'open' && !item.closed?.rejected && (!item.lead || item.lead === lead?.id)
    && item.answer?.via === 'page' && item.answer.counts === true && item.answer.choice === 'Yes' && !item.answer.words && item.answer.version === item.version
    && !(item.undo && now() < item.undo.at + (item.undo.hold ?? 0)));
  /** It ends when they take it back or the card changes. */
  const pageHolds = async (yes, lead) => {
    const item = (await needs()).items.find(i => i.id === yes.need);
    return countedYes(item, lead) && item.version === yes.version && item.answer.submission === yes.submission;
  };
  /** What was typed since may end it. A chat that cannot be read says nothing, and that is no yes. */
  const stillMeant = async (yes, chat) => yes.by !== 'chat' || chat().then(all => !tookBack(all, yes.saidAt, yes.usedAt), () => false);
  /** A yes on a card is for the lead that asked, as one in a chat is for that chat. */
  const cardHolds = async (yes, lead) => {
    const {key} = await read();
    const item = (await needs()).items.find(i => i.id === yes.need);
    return Boolean(key && item && (!item.lead || item.lead === lead?.id) && item.version === yes.version && item.status !== 'open' && !item.closed?.rejected && item.answer?.choice === 'Yes' && item.answer.submission === yes.submission && signed(key.public, yes));
  };

  const nextStep = (project, ship, who, lead) => {
    const commit = short(ship.commit);
    if (!who?.main) return `Do not try another way. Tell the lead what is ready${commit ? ` (commit ${commit})` : ''}, what it changes and how it was tested; it asks.`;
    if (ship.around && ship.act === 'push') return 'Push it without `--no-verify`, `core.hooksPath` or other settings of git.';
    if (ship.deletes) return 'Do not try another way: say that it is needed, and leave it to them to do.';
    if (ship.after) return 'What stands before it in the same command may still change what goes out. Run those steps first, then this one by itself, with nothing but `cd` before it.';
    if (!commit && takesCommit(ship)) return 'It is not clear which commit it would take. Commit what lies in the folder, or name the commit, and run it from there.';
    const to = ship.to === 'staging' ? 'staging' : 'production';
    const question = commit ? goQuestion({commits: [commit], to, rewrites: ship.rewrites || ship.behind}) : `May I run \`<this command, exactly>\` for ${project}?`;
    return `Do not try another way. Say here in a sentence or two what changes, and end that message with exactly this question: ${question} After a plain yes run `
      + `\`${WB} approve '{"project":"${project}",${commit ? `"commit":"${commit}"${to === 'staging' ? ',"to":"staging"' : ''}${ship.rewrites || ship.behind ? ',"rewrites":true' : ''}` : '"command":"<this command, exactly>"'},"what":"<a few words>","words":"<the whole answer, word for word>"}'\`, then this again.${lead ? '' : ' It counts for this chat only.'}`;
  };

  /**
   * Why one thing must not go out now, or null. `command` is what runs, when that is known. What goes without a yes is kept,
   * so that it can be told.
   */
  const check = async (ship, {who, command, note = true} = {}) => {
    const project = ship.project;
    const what = ship.act === 'always' ? (ship.why === 'keys' ? 'changes passwords or keys' : 'makes something public') : ship.deletes ? `deletes the branch ${ship.branch}` : ship.name ? `starts ${ship.name}` : `pushes to ${ship.branch}`;
    if (!project) {
      if (ship.to === 'away') return null;
      return `Not run: this ${what}, and it is not clear for which project. Go into the project's own folder first (\`cd … &&\`) and write the remote, the branch and the commit out. Do not try another way.`;
    }
    const state = await read();
    const {level, staging, alone} = standing(state, project);
    // Its code may not leave for another address either.
    if (ship.from && ship.from !== project && standing(state, ship.from).level === 'prepare') return check({...ship, project: ship.from, from: undefined}, {who, command, note});
    if (level === 'prepare') {
      return `Not run: this ${what}. ${project} is set to "prepare": build and test, and nothing leaves this Mac. Say what is ready; the person this Mac belongs to can change that in the lead chat or under System, Permissions.`;
    }
    if (ship.to === 'away') return null;
    const lead = Boolean(await leadFor(who, project));
    const small = state.yeses.find(y => y.by === 'alone' && !y.void && y.project === project && y.commit === ship.commit && alone.includes(y.kind));
    const free = !(ship.around && ship.act === 'push') && ship.act !== 'always' && ship.to !== 'unclear' && !ship.deletes && !ship.rewrites && (ship.to === 'staging' ? level === 'trust' || staging === 'free' : level === 'trust' && lead);
    if (free || (small && lead && !ship.rewrites && !ship.deletes && ship.act !== 'always' && ship.to !== 'unclear')) {
      if (note && ship.to === 'live') await wentAlone(ship, project);
      return null;
    }
    if (!(ship.around && ship.act === 'push')) {
      // A chat of months is a large file, so it is read last and once.
      let read_;
      const chat = () => (read_ ??= turns(who));
      for (const yes of state.yeses) {
        if (!(await covers(yes, ship, project, who, command, chat, state.stopped))) continue;
        // Until it went where it was meant for, any doubt still ends it.
        await change(fresh => {
          const used = fresh.yeses.find(y => y.id === yes.id);
          if (!used) return;
          if (yes.to !== 'live' || ship.to === 'live') used.usedAt ??= now();
          used.uses = {[ship.to]: now(), ...used.uses};
        });
        return null;
      }
    }
    const why = ship.behind && level !== 'trust' ? `it is older than what is live, so it would take that back, and ${project} is set to ask first`
      : ship.around && ship.act === 'push' ? 'it goes around the check that git makes, which no push to a live or staging branch may do'
      : ship.act === 'always' ? 'that always needs a yes first, in every project'
      : ship.rewrites ? 'it throws away what is there now, which always needs a yes first'
        : ship.deletes ? 'that always needs a yes first'
          : level === 'trust' ? `for ${project} only the lead releases by itself`
            : ship.to === 'staging' ? `${project} is set to ask before anything goes to its staging, which others use` : `${project} is set to ask before anything goes live`;
    const loose = ship.loose ? ' The folder holds changes that are in no commit and would go along: commit them, or use a clean copy.' : '';
    const other = !ship.commit || ship.act === 'always' ? undefined : state.yeses.findLast(y => y.project === project && y.commit && y.commit !== ship.commit && !y.void && now() - y.at < DAY);
    return `Not run: this ${what}, and ${why}.${loose}${other ? ` The yes for ${short(other.commit)} does not cover ${short(ship.commit)}.` : ''} ${nextStep(project, ship, who, lead)}`;
  };

  const wentAlone = async (ship, project) => {
    const known = ship.old && ship.commit ? (await git(ship.dir, ['log', '--format=%s', '--max-count=200', `${ship.old}..${ship.commit}`], {allowFailure: true})).trim().split('\n').filter(Boolean) : [];
    await change(state => {
      const text = known.length ? `${flat(known[0]).slice(0, 120)}${known.length > 1 ? `, and ${known.length - 1} more` : ''}` : ship.name ?? `a push to ${ship.branch}`;
      const same = state.alone.findLast(a => a.project === project && a.commit === ship.commit && now() - a.at < DAY / 4);
      // A release script pushes on its own, and the push knows best what is in it.
      if (same) Object.assign(same, known.length ? {text} : {});
      else state.alone.push({project, commit: ship.commit, text, at: now()});
      if (ship.rollback) state.bad.push({project, at: now(), what: 'It was taken back.', auto: true});
    });
  };

  /**
   * Keeps a yes: {project, commit or command, to, what, kind, words, need}. The chat must have named that commit right before,
   * on the card `need` or in its last words. With "no": true it keeps that the answer was no, and a yes given before is void.
   */
  const approve = async ({project: given, commit, command, to = 'live', what, kind, words, need, no = false, rewrites = false}, {who, dir = process.cwd()} = {}) => {
    const project = named(given);
    if (!['live', 'staging'].includes(to)) throw new Error('"to" is "live" or "staging"');
    if (!commit === !command) throw new Error('Give the "commit", or for something without one the exact "command"');
    if (commit && !/^[\da-f]{7,40}$/i.test(commit)) throw new Error('Give the commit by its number, at least 7 characters. A branch can move on');
    if (kind !== undefined && !Object.hasOwn(KINDS, kind)) throw new Error(`"kind" is for small changes only: ${Object.keys(KINDS).join(', ')}`);
    const about = flat(what).slice(0, 160);
    if (!about) throw new Error('Say in "what" what it is, in a few plain words');
    const held = commit && (await ships().holding(project, commit.toLowerCase(), dir));
    if (commit && !held) throw new Error(`No repo of ${project} has a commit ${commit}`);
    // What is asked stands on one line, where a break would read like a space.
    if (command && !no && !PLAIN.test(command.trim())) throw new Error('Put the command on one line, with plain letters and signs (ASCII) and single spaces, and ask for that one');
    const state = await read();
    const setting = standing(state, project);
    const base = {id: `yes-${randomUUID().slice(0, 8)}`, project, what: about, ...(kind && {kind}), at: now()};
    /** Looked up and kept in one go, so that one answer gives one yes, also when it is used twice at the same moment. */
    const keep = (yes, same = () => false) => change(fresh => {
      const before = fresh.yeses.find(y => same(y) && y.to === yes.to && y.commit === yes.commit && y.command === yes.command);
      if (before?.void || before?.usedAt) throw new Error('This yes was used already, or taken back: one yes is for one time. Ask again.');
      if ((yes.saidAt ?? Infinity) <= fresh.stopped) throw new Error('They wrote "stop" since. Ask again.');
      if (before) return before;
      fresh.yeses.push(yes);
      return yes;
    });

    if (!words && need && !no) {
      const lead = await leadFor(who, project);
      if (!lead) throw new Error(`Only the lead of ${project} uses a yes from a card`);
      const item = (await needs()).items.find(i => i.id === need);
      if (!countedYes(item, lead) || flat(item.project).toLowerCase() !== project.toLowerCase()) throw new Error('This card holds no plain yes that counts by itself: it waits for the word in the chat, can still be undone, was changed or has a condition. Ask here, and give the "words" of the answer.');
      if (rewrites) throw new Error('Replacing what is there now needs an answer in this chat');
      const {covers: about_, version, answer} = item;
      if (commit) {
        const commits = about_.commit?.toLowerCase().match(/\b[\da-f]{7,40}\b/g) ?? [];
        if (!commits.some(n => held.commit.startsWith(n))) throw new Error(`That card is not about the commit ${short(held.commit)}`);
        cardGoes(about_, to);
      } else {
        if (about_.commit || about_.command !== command.trim() || shipsIn(command, {cwd: dir}).some(takesCommit)) throw new Error('That card does not name exactly this command, or it takes a commit out: then the card has to name the commit');
        if (now() - answer.at > COMMAND_LASTS) throw new Error('That was said more than an hour ago. Ask again.');
      }
      const yes = await keep({...base, by: 'page', saidAt: answer.at, need, version, submission: answer.submission, ...(commit ? {commit: held.commit, to} : {command: marked(command)})}, y => y.by === 'page' && y.need === need && y.submission === answer.submission);
      return {approved: yes.id, project, ...(commit ? {commit: held.commit, to} : {for: 'exactly this command, within the hour'})};
    }
    if (!words) {
      if (no || command || !kind || !setting.alone.includes(kind)) throw new Error('Give the "words" of the answer, word for word');
      if (!(await leadFor(who, project))) throw new Error('Only the lead lets something go by itself');
      const reason = await tooMuch(held);
      if (reason) throw new Error(`This is no small change (${reason}), so ask first.`);
      return keep({...base, by: 'alone', commit: held.commit, to: 'live'});
    }
    const turn = await said(words, who, {whole: !no});
    if (no) {
      return change(fresh => {
        for (const y of fresh.yeses) if (y.project === project && (commit ? y.commit === held.commit : y.command === marked(command))) y.void = now();
        fresh.yeses.push({...base, by: 'chat', no: true, void: now(), words: flat(words), chat: who.id});
        return {project, no: true};
      });
    }
    if (turn.back || turn.at <= state.stopped) throw new Error('Something was typed after that answer, so it is not clear that it still holds. Ask again.');
    // The card gives the sentence to write here, "Yes: " and what it covers.
    const asked = (await needs()).items.find(i => i.kind === 'approval' && i.status !== 'closed' && i.updatedAt < turn.at && flat(i.project).toLowerCase() === project.toLowerCase() && isCard(turn, i) && (!need || i.id === need));
    if (commit) {
      if (asked) cardGoes(asked.covers, to);
      const go = asked ? {commits: asked.covers?.commit?.toLowerCase().match(/\b[\da-f]{7,40}\b/g) ?? [], live: /production/.test(goesTo(asked.covers)), rewrites: false} : readGo(turn);
      const question = goQuestion({commits: [short(held.commit)], to: to === 'staging' ? 'staging' : 'production', rewrites});
      if (!go) throw new Error(`This is no plain yes to the question that has to stand before it. Say what changes, end your message with exactly this, and use the answer:\n${question}`);
      if (!go.commits.some(n => held.commit.startsWith(n))) throw new Error(`That was not about the commit ${short(held.commit)}. End your message with exactly this, and use the answer:\n${question}`);
      if (to === 'live' && !go.live) throw new Error(`Production was not named, so this yes counts for staging only. For production end your message with exactly this:\n${question}`);
      if (rewrites && !go.rewrites) throw new Error(`Nobody said that it replaces what is there now. End your message with exactly this:\n${question}`);
    } else {
      if (now() - turn.at > COMMAND_LASTS) throw new Error('That was said more than an hour ago. Ask again.');
      if (!(asked ? asked.covers.command === command.trim() : letsRun(turn, command, project))) throw new Error(`The question has to be about exactly this command. End your message with this, and use the answer:\n${runQuestion(command, project)}`);
      if (shipsIn(command, {cwd: dir}).some(takesCommit)) throw new Error('This takes a commit out, so ask for that and give "commit" in place of "command".');
    }
    const live = commit && (held.repo.live ? (await git(held.repo.path, ['log', '--format=%h %s', '--max-count=30', `${held.repo.live}..${held.commit}`], {allowFailure: true})).trim().split('\n').filter(Boolean) : []);
    const yes = await keep({...base, by: 'chat', words: flat(words), chat: who.id, saidAt: turn.at, ...(commit ? {commit: held.commit, to, ...(rewrites && {rewrites})} : {command: marked(command)}), ...(asked && {need: asked.id})}, y => y.by === 'chat' && !y.no && y.chat === who.id && y.saidAt === turn.at);
    return {approved: yes.id, project, ...(commit ? {commit: held.commit, to} : {for: 'exactly this command, within the hour'}), ...(live?.length && {takesLive: live})};
  };

  /** Why a change is no small one, or null. The lead says what kind it is; this looks for itself. */
  const tooMuch = async ({repo, commit}) => {
    if (!repo.live) return 'it is not known what is live';
    const rows = (await git(repo.path, ['diff', '--numstat', '--no-renames', `${repo.live}...${commit}`])).trim().split('\n').filter(Boolean).map(r => r.split('\t'));
    if (rows.length > SMALL.files) return `${rows.length} files`;
    const lines = rows.reduce((n, [a, d]) => n + (a === '-' ? SMALL.lines + 1 : Number(a) + Number(d)), 0);
    if (lines > SMALL.lines) return `${lines} lines`;
    const path = rows.find(r => TOUCHY.test(r[2]))?.[2];
    return path ? `it changes ${path}` : null;
  };

  // ── A yes given on a card, confirmed on this Mac by a finger or its password ──────────────────────────────────────────

  /** What a card's yes is for, exactly. Null when the card names no commit of its project. */
  const cardFor = async item => {
    const commit = /\b[\da-f]{7,40}\b/i.exec(item.covers?.commit ?? '')?.[0];
    const project = areas().map(a => a.name).find(n => n.toLowerCase() === flat(item.project).toLowerCase());
    if (!project || !goesTo(item.covers ?? {}) || (item.covers?.commit && item.covers.command)) return null;
    const held = commit && (await ships().holding(project, commit.toLowerCase(), undefined));
    if (item.covers?.commit && !held) return null;
    const runs = !held && flat(item.covers?.command);
    // The sheet has to show all of it.
    if (runs && (runs.length > 200 || shipsIn(runs).some(takesCommit))) return null;
    return {need: item.id, version: item.version, submission: item.answer?.submission, project, what: flat(item.question), ...(runs && {runs, command: marked(runs)}), ...(held && {commit: held.commit, to: goesTo(item.covers) === 'staging' ? 'staging' : 'live'})};
  };
  const useKey = async make => {
    const {key} = await read();
    if (key) return key;
    const made = await make();
    return change(state => (state.key ??= made));
  };
  /** Kept only when the Mac's own key signed exactly this, and only once. */
  const keepTouched = card => change(state => {
    if (!state.key || !signed(state.key.public, card)) throw new Error('This was not confirmed on this Mac');
    if (state.yeses.some(y => y.number === card.number)) throw new Error('This confirmation was used already');
    state.yeses.push({id: `yes-${randomUUID().slice(0, 8)}`, by: 'touch', at: now(), ...card});
    return card;
  });

  // ── Proposals: one question each, once ────────────────────────────────────────────────────────────────────────────

  const lastYeses = (state, project) => {
    const kept = [];
    for (const y of state.yeses.filter(y => y.project === project && y.by !== 'alone' && (y.no || y.to === 'live')).toReversed()) {
      // One message that covers three repos is one yes.
      if (y.chat && kept.some(k => k.chat === y.chat && k.saidAt === y.saidAt)) continue;
      if (y.no || !y.kind || (kept[0] && y.kind !== kept[0].kind)) break;
      kept.push(y);
    }
    return kept;
  };
  const proposals = async () => {
    const state = await read();
    const found = [];
    for (const project of new Set(state.yeses.map(y => y.project))) {
      const now_ = standing(state, project);
      const row = lastYeses(state, project);
      const kind = row[0]?.kind;
      if (now_.level === 'ask' && row.length >= IN_A_ROW && !now_.alone.includes(kind)) {
        found.push({key: `alone:${project}:${kind}`, project, question: `May ${KINDS[kind]} in ${project} go live by themselves from now on?`, choices: ['Yes, by themselves', 'Keep asking me'],
          background: `You said yes to the last ${row.length} in a row: ${row.slice(0, 3).map(y => y.what).join('; ')}. Only small ones would go, up to ${SMALL.files} files and ${SMALL.lines} lines, nothing about sign-in, payments or the database. You can take it back at any time.`});
      }
    }
    const bad = state.bad.findLast(b => now() - b.at < 3 * DAY);
    if (bad && standing(state, bad.project).level === 'trust') {
      found.push({key: `bad:${bad.project}:${bad.at}`, project: bad.project, question: `Shall I ask you before each ${bad.project} release for a week?`, choices: ['Yes, for a week', 'No, go on as before'],
        background: `A release of ${bad.project} went wrong. ${bad.what} After the week it goes on as it is now.`});
    }
    return found.filter(p => !state.asked.some(a => a.key === p.key));
  };
  const proposed = key => change(state => void state.asked.push({key, at: now()}));
  /** What was tapped under such a question. Only the first choice changes something. */
  const answered = async ({key, choice}, {proof} = {}) => {
    const {asked} = await read();
    if (!asked.some(a => a.key === key && !a.done)) return;
    const [kind, project, what] = key.split(':');
    if (/^Yes/.test(choice)) {
      const state = await read();
      const {until, then, ...is} = standing(state, project);
      if (kind === 'alone') await set({project, alone: [...new Set([...is.alone, what])]}, {tap: true, proof, by: 'question'}).catch(error => console.error(`Permissions: ${error.message}`));
      else if (is.level === 'trust') {
        await set({project, level: 'ask', staging: 'free'}, {tap: true, by: 'question'});
        await change(fresh => Object.assign(fresh.projects[project], {until: now() + BACK_FOR, then: is}));
      }
    }
    await change(state => void (state.asked.find(a => a.key === key).done = now()));
  };
  /** They wrote "stop" on the Chat page: no yes from before that lets anything go. */
  const stop = at => change(state => void (state.stopped = at));
  const wentWrong = async ({project: given, bad}, {who} = {}) => {
    const project = named(given);
    if (!(await leadFor(who, project))) throw new Error('Only the lead of a project says that its release went wrong. Tell it.');
    await change(state => void state.bad.push({project, at: now(), what: `${flat(bad).slice(0, 300).replace(/[.\s]*$/, '')}.`}));
    return {project, noted: true};
  };

  // ── How it stands, in plain words ─────────────────────────────────────────────────────────────────────────────────

  const day = at => (now() - at < 6 * DAY ? new Date(at).toLocaleDateString('en-US', {weekday: 'short'}) : new Date(at).toLocaleDateString('en-US', {month: 'short', day: 'numeric'}));
  const sentence = (project, {level, staging, alone, until}) => {
    const first = level === 'prepare' ? 'I build and test, and nothing leaves this Mac.'
      : level === 'trust' ? 'I release by myself, in bundles, and tell you afterwards.'
        : `I ask you before anything goes live${staging === 'free' ? '' : ', and before staging'}.`;
    const small = level === 'ask' && alone.length ? ` ${alone.map(k => KINDS[k]).join(' and ').replace(/^./, c => c.toUpperCase())} go by themselves.` : '';
    return `${project}: ${first}${small}${until ? ` That is until ${new Date(until).toLocaleDateString('en-US', {month: 'short', day: 'numeric'})}, then by myself again.` : ''}`;
  };
  const view = async () => {
    const state = await read();
    const names = [...new Set([...ships().leaving, ...Object.keys(state.projects)])];
    const seen = new Set();
    return {
      projects: names.map(project => {
        const is = standing(state, project);
        const yes = state.yeses.findLast(y => y.project === project && !y.no && y.by !== 'alone');
        return {project, level: is.level, at: state.projects[project]?.at ?? 0, says: `${sentence(project, is)}${yes && is.level === 'ask' ? ` Last yes: ${day(yes.at)}, ${yes.what.replace(/[.?!]+$/, '')}.` : ''}`};
      }),
      always: `Always your yes first, everywhere: ${ALWAYS}.`,
      alone: state.alone.filter(a => now() - a.at < 7 * DAY).reverse().filter(a => {
        const key = `${a.project} ${a.commit ?? a.at}`;
        return !seen.has(key) && seen.add(key);
      }).map(({project, text, at}) => ({project, text: text.replace(/^./u, c => c.toUpperCase()), at})),
    };
  };
  const history = async ({project: given}) => ({history: (await read()).history.filter(h => h.project === named(given)).reverse()});

  return {set, undo, approve, check, ships, cardFor, useKey, keepTouched, proposals, proposed, answered, wentWrong, stop, view, history, read, tellGuard, hooks: join(folder, 'guard/hooks'), standing: async project => standing(await read(), project)};
};

/** The text the Mac's key signs. The number makes each one good for a single time. */
export const cardText = ({need, version, submission, project, commit, to, runs, what, number}) => JSON.stringify({need, version, submission, project, commit, to, runs, what, number});
const signed = (key, card) => {
  try {
    return verify('sha256', Buffer.from(cardText(card)), {key: `-----BEGIN PUBLIC KEY-----\n${key}\n-----END PUBLIC KEY-----`, dsaEncoding: 'der'}, Buffer.from(card.signature, 'base64'));
  } catch {
    return false;
  }
};
