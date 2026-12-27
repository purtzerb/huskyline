import {rmSync} from 'node:fs';
import {chmod, mkdir, rm} from 'node:fs/promises';
import {connect, createServer} from 'node:net';
import {join} from 'node:path';
import {DATA_DIR} from './util.mjs';

/**
 * The line between the lead chat in omp and the server. omp's side (`omp/chat-inbox.ts`) says what it does right now, also what it is
 * writing, and takes the few orders a button on the Chat page has. What was said is not here: that is in omp's own file. One JSON a line.
 */
/** macOS takes 104 characters at most, so the name is short. */
const at = (id, inbox) => join(inbox, `.${id.slice(-12)}`);
const INBOX = join(DATA_DIR, 'inbox');
/** Words come faster than anybody reads. */
const SAY_EVERY = 150;
const ORDER_MS = 10_000;

const lines = (socket, heard) => {
  let rest = '';
  socket.setEncoding('utf8').on('data', part => {
    const all = (rest + part).split('\n');
    rest = all.pop();
    for (const line of all) heard(JSON.parse(line));
  });
};
const write = (socket, value) => socket.writable && socket.write(`${JSON.stringify(value)}\n`);

/** omp's side. `state()` is what it says of itself, `orders` what it can be told: {name: async given => value}. */
export const openLine = async (id, {state, orders, inbox = INBOX}) => {
  const path = at(id, inbox);
  await mkdir(join(inbox, id), {recursive: true, mode: 0o700});
  await rm(path, {force: true});
  const all = new Set();
  let said = '';
  let timer = null;
  const say = () => {
    timer = null;
    const now = JSON.stringify(state());
    if (now === said) return;
    said = now;
    for (const socket of all) write(socket, {now: JSON.parse(now)});
  };
  const server = createServer(socket => {
    all.add(socket);
    socket.on('close', () => all.delete(socket)).on('error', () => {});
    lines(socket, async ({n, order, ...given}) => {
      try {
        if (!Object.hasOwn(orders, order)) throw new Error('This chat does not know that yet');
        write(socket, {n, value: (await orders[order](given)) ?? {}});
      } catch (error) {
        write(socket, {n, error: error.message});
      }
    });
    write(socket, {now: state()});
  });
  await new Promise((done, fail) => server.once('error', fail).listen(path, done));
  server.on('error', () => {}).unref();
  await chmod(path, 0o600);
  return {
    changed: () => {
      if (all.size) timer ??= setTimeout(say, SAY_EVERY);
    },
    close: () => {
      clearTimeout(timer);
      for (const socket of all) socket.destroy();
      server.close();
      rmSync(path, {force: true});
    },
  };
};

/** The server's side. `moved` hears of every change. `now(id)` is null while no such chat is there, as with one opened before this was. */
export const createLines = ({inbox = INBOX, moved = () => {}} = {}) => {
  const known = new Map();
  let last = 0;
  const line = id => {
    if (known.has(id)) return known.get(id);
    const one = {now: null, asked: new Map(), socket: connect(at(id, inbox))};
    known.set(id, one);
    lines(one.socket, ({now, n, value, error}) => {
      if (now) {
        one.now = now;
        moved();
        return;
      }
      one.asked.get(n)?.(error, value);
      one.asked.delete(n);
    });
    one.socket.on('error', () => {}).on('close', () => {
      // Asked for again with the next look.
      known.delete(id);
      for (const answer of one.asked.values()) answer('The lead chat was closed');
      if (one.now) moved();
    }).unref();
    return one;
  };
  return {
    now: id => line(id).now,
    order: (id, order, given = {}) => new Promise((done, fail) => {
      const one = line(id);
      if (!one.now) return fail(new Error('The lead chat cannot be told this from here yet. It can once it was opened anew in omp.'));
      const n = ++last;
      const timer = setTimeout(() => {
        one.asked.delete(n);
        fail(new Error('The lead chat did not answer'));
      }, ORDER_MS);
      one.asked.set(n, (error, value) => {
        clearTimeout(timer);
        if (error) fail(new Error(error));
        else done(value);
      });
      write(one.socket, {n, order, ...given});
    }),
  };
};
