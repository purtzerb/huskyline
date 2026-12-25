import {randomBytes, timingSafeEqual} from 'node:crypto';
import {link, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {covers, isMain, leadOf, outside} from './lead.mjs';
import {ownerOf} from './leads.mjs';
import {createNeeds, Stale, UNDO_HOLD} from './needs.mjs';
import {handedOver, sendToLead} from './talk.mjs';
import {DATA_DIR, HOME, OWNER, ROOT, run, TERN, shown} from './util.mjs';

const EVERY = 15_000;

/**
 * A Tern tab that reports it is waiting on the owner, which Tern shows them, on their paired phone too when they are away from this
 * Mac. The words are a chat's, so anything that could steer the terminal is taken out.
 */
export const noticeCommand = item => {
  const plain = text => shown(text).replace(/[\p{Cc}\p{Cf}]/gu, ' ');
  const base64 = text => Buffer.from(text).toString('base64');
  const title = `Urgent: ${plain(item.project)}`;
  const question = plain(item.question);
  const report = `\x1b]7501;state=blocked:id=needs:kind=question:title=${base64(title)}:msg=${base64(question)}\x07`;
  const show = 'printf %s "$1"; printf "\\n%s\\n\\nAnswer it on the Needs page. Return closes this.\\n" "$2"; read -r _';
  return ['new', 'tab', '--cwd', HOME, '--', '/bin/sh', '-c', show, 'needs', report, `${title}: ${question}`];
};

const KEY = /^[0-9a-f]{48}$/;

/** Tells the page apart from other things on this Mac that talk to the server without reading it. */
export const pageKey = async folder => {
  const file = join(folder, 'needs-page-key');
  const read = () => readFile(file, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  await mkdir(folder, {recursive: true, mode: 0o700});
  let key = await read();
  if (!KEY.test(key)) {
    // Written aside and put in place whole, so a crash or a full disk never leaves half a key. Two may ask at once.
    // Two pages can ask at once on the very first start, so each has a file of its own.
    const fresh = `${file}.${randomBytes(6).toString('hex')}`;
    await writeFile(fresh, randomBytes(24).toString('hex'), {mode: 0o600});
    await link(fresh, file).catch(async error => {
      if (error.code !== 'EEXIST') throw error;
      if (!KEY.test(await read())) await rename(fresh, file);
    });
    await rm(fresh, {force: true});
    key = await read();
  }
  if (!KEY.test(key)) throw new Error(`${file} does not hold a key`);
  return key;
};

export const sameKey = (given = '', key) => {
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
};

export const needsService = ({tasks, chats, folder = DATA_DIR, confirm, sheet = 90_000}) => {
  const needs = createNeeds({folder, lead: {send: sendToLead, check: handedOver}, ownerOf, notify: item => run(TERN, noticeCommand(item))});
  let keyRead = null;
  const key = () => (keyRead ??= pageKey(folder).catch(error => {
    keyRead = null;
    throw error;
  }));
  const refresh = async () => needs.syncBatches(await tasks());
  const soon = () => needs.tick().catch(error => console.error(`Needs list: ${error.message}`));
  /** Who is asking, by the chat the command came from: never by a name the request gives itself. */
  const senderOf = async from => {
    const chat = from && (await chats()).find(c => c.id === from);
    const lead = chat && leadOf(chat);
    return {title: chat?.title || (from ? `chat ${from}` : 'a terminal'), isLead: Boolean(lead), ...(lead && {lead, isMain: isMain(lead)})};
  };
  /** A lead for some projects settles what is theirs, or what it asked itself. */
  const within = lead => item => {
    if (!covers(lead, item.project) && item.lead !== lead.id) throw new Error(outside(lead, `${item.id} (${item.project})`));
  };
  const list = async params => {
    // Batches that cannot be read must not hide the rest of the list.
    await refresh().catch(error => console.error(`Needs list: ${error.message}`));
    return needs.list(params);
  };

  /** An accepted to-do reaches the lead as soon as Undo has run out, not at the next round. */
  const tapped = result => {
    soon();
    setTimeout(soon, UNDO_HOLD + 500).unref();
    return result;
  };
  const confirmed = async ({id, submission}) => {
    const item = await needs.confirming({id, submission, most: sheet + 10_000});
    if (!item) return;
    const yes = await confirm(item).catch(error => void console.error(`Approval: ${error.message}`));
    await needs.confirming({id, submission, confirmed: Boolean(yes)});
  };
  // What only the page may do. A chat has `needAnswer`, which is recorded as the chat's.
  const PAGE = {
    answer: async body => {
      const result = await needs.answer(body);
      // The page has its answer at once; the sheet on the Mac can stand there for a while.
      if (confirm && body.choice === 'Yes' && !result.already) confirmed(body).catch(error => console.error(`Needs list: ${error.message}`)).finally(soon);
      return tapped(result);
    },
    batch: async body => tapped(await needs.batch(body)),
    undo: body => needs.undo(body),
    snooze: body => needs.snooze(body),
  };

  /** What looks at messages is made after this list, and given with `lookWith`: {relist, freshen, lookFirst}. */
  let messages = {relist: async () => null, freshen: async () => {}, lookFirst: async () => []};
  /** As it may be told to the owner now. A look that fails hides what it could not see, never the rest. */
  const fresh = async params => {
    await messages.freshen().catch(error => console.error(`Needs list: ${error.message}`));
    const [shown, lookFirst] = await Promise.all([list(params), messages.lookFirst()]);
    return {...shown, ...(lookFirst.length && {lookFirst: {what: `From messages, for you and not for ${OWNER}: read each conversation to its end, then \`huskyline needLooked\``, count: lookFirst.length, items: lookFirst.slice(0, 10)}})};
  };

  return {
    /** What the inbox hands over and takes back. */
    inbox: {add: needs.fromInbox, items: needs.inInbox, checked: needs.checked, close: (id, reason, proof) => needs.close({id, reason}, 'Huskyline', {proof})},
    answers: needs.answers,
    lookWith: given => (messages = given),
    fresh,
    /** For routines: one of Huskyline's own items, and who a command came from. */
    add: needs.add,
    answeredFrom: needs.answeredFrom,
    ofType: needs.ofType,
    /** Huskyline saw that it is over. */
    close: (id, reason) => needs.close({id, reason}, 'Huskyline'),
    list,
    senderOf,
    methods: {
      // The pane and the page read the list as it stands; a chat that asks may tell the owner of it.
      needs: async ({from, ...params} = {}) => (from && (await senderOf(from)).isLead ? fresh(params) : list(params)),
      need: async ({from, about, looked, ...item}) => {
        const {title, lead} = await senderOf(from);
        const message = item.kind === 'approval' ? null : await messages.relist({...item, about, looked});
        return needs.add({...item, ...(message && {check: {at: Date.now(), to: 'show'}})}, {askedBy: title, lead: lead?.id, message});
      },
      needAnswer: async ({from, ...answer}) => {
        const sender = await senderOf(from);
        // Keeps another chat from answering for them by mistake. The sender id itself can be faked.
        if (!sender.isLead) throw new Error(`Only the lead chat records what ${OWNER} said. Tell it instead.`);
        return needs.record(answer, sender.title, {from, lead: sender.lead.id, may: within(sender.lead)});
      },
      needSnooze: ({id, until}) => needs.snooze({id, until}),
      needClose: async ({from, ...request}) => {
        const sender = await senderOf(from);
        return needs.close(request, sender.title, {isLead: sender.isLead, may: sender.lead && within(sender.lead)});
      },
      needNotify: needs.setNotify,
    },
    /** For `now`, which has to answer whatever state the list is in. */
    summary: async () => {
      try {
        const {open, snoozed, ready, undelivered, problem} = await list();
        return {waiting: open.length, urgent: open.filter(i => i.urgency === 'urgent').length, snoozed: snoozed.length, readyToConfirm: ready.length, answersNotYetWithLead: undelivered, ...(problem && {problem})};
      } catch (error) {
        return {problem: error.message};
      }
    },
    start: () => {
      // Tern's panes read it from the file and never ask for a page.
      key().catch(error => console.error(`Needs list: ${error.message}`));
      const look = () => refresh().then(soon, error => console.error(`Needs list: ${error.message}`));
      setInterval(look, EVERY);
      return look();
    },
    /** The page and its two buttons. The request's host and origin were already checked. */
    handle: async (req, res, pathname, {json, readBody}) => {
      const page = req.method === 'GET' && pathname === '/needs';
      const action = req.method === 'POST' && pathname.startsWith('/needs/') && pathname.slice('/needs/'.length);
      if (!page && !(action && Object.hasOwn(PAGE, action))) return false;
      try {
        if (page) {
          const html = (await readFile(join(ROOT, 'web/needs.html'), 'utf8')).replace('__PAGE_KEY__', await key());
          res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY'});
          res.end(html);
        } else if (!req.headers.origin || !sameKey(req.headers['x-needs-key'], await key())) json(403, {error: 'Only the Needs page can do this'});
        else if (req.headers['content-type'] !== 'application/json') json(415, {error: 'Send JSON'});
        else json(200, await PAGE[action](await readBody(req)));
      } catch (error) {
        json(error instanceof Stale ? 409 : 400, {error: error.message});
      }
      return true;
    },
  };
};
