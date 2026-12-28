import {open, stat} from 'node:fs/promises';

const CHUNK = 1 << 20;

/** Taking in a day of chats is seconds of work. After this many milliseconds of it, over all files, all else gets its turn: a page needs some ten turns. */
const AT_ONCE = 10;
let since = 0;
let pieces = Promise.resolve();
const myTurn = () => (pieces = pieces.then(() => (performance.now() - since < AT_ONCE ? null : new Promise(done => setImmediate(() => {
  since = performance.now();
  done();
})))));
/** Null as long as it may go on, else what to wait for: one wait for each of thousands of lines would cost more than they do. */
export const turn = () => (performance.now() - since < AT_ONCE ? null : myTurn());

/** Reads a growing file of lines, each time only what was added. A file that was replaced or cut is read afresh. */
export const follow = (file, make, parse = JSON.parse) => {
  let state = make();
  let offset = 0;
  let inode = null;
  let rest = Buffer.alloc(0);
  let generation = 0;
  let reading = null;

  const read = async () => {
    const info = await stat(file);
    if (inode !== null && (info.ino !== inode || info.size < offset)) {
      state = make();
      offset = 0;
      rest = Buffer.alloc(0);
      generation++;
    }
    inode = info.ino;
    if (info.size === offset) return;
    const handle = await open(file);
    try {
      const buffer = Buffer.alloc(Math.min(CHUNK, info.size - offset));
      while (offset < info.size) {
        const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, info.size - offset), offset);
        if (!bytesRead) break;
        offset += bytesRead;
        await myTurn();
        let data = buffer.subarray(0, bytesRead);
        if (rest.length) data = Buffer.concat([rest, data]);
        let from = 0;
        for (let to; (to = data.indexOf(10, from)) >= 0; from = to + 1) {
          const wait = turn();
          if (wait) await wait;
          try {
            state.add(parse(data.toString('utf8', from, to)));
          } catch {
            // A line that cannot be read or understood must not take the ones after it with it.
          }
        }
        // Copied, because the next read writes over the same buffer. The last line may still be half written.
        rest = Buffer.from(data.subarray(from));
      }
    } finally {
      await handle.close();
    }
  };

  return {
    get state() {
      return state;
    },
    get generation() {
      return generation;
    },
    update: () => (reading ??= read().finally(() => (reading = null))),
  };
};
