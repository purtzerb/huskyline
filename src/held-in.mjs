import {git} from './util.mjs';

const COMMIT = /^[0-9a-f]{40}$/;
export const contained = new Map();
const trees = new Map();
/** The state of all files at a commit. */
const treeOf = async (repo, id) => {
  if (!trees.has(id)) trees.set(id, (await git(repo, ['rev-parse', `${id}^{tree}`])).trim());
  if (trees.size > 5000) trees.delete(trees.keys().next().value);
  return trees.get(id);
};
/**
 * Whether everything of the commit `tip` is in `ref` already, however it got there. For two commits the answer never changes. `inside: false` when it is
 * known that the commit itself is not in there.
 */
export const holds = async (repo, tip, ref, {inside} = {}) => {
  const at = COMMIT.test(ref) ? ref : await git(repo, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).then(t => t.trim(), () => '');
  if (!at) return false;
  const key = `${tip}>${at}`;
  if (!contained.has(key)) {
    const compare = async () => {
      if (inside === undefined && await git(repo, ['merge-base', '--is-ancestor', tip, at]).then(() => true, () => false)) return true;
      // Squashed into it: merging the branch would change nothing.
      const [merged, tree] = await Promise.all([git(repo, ['merge-tree', '--write-tree', at, tip]).then(t => t.split('\n')[0], () => null), treeOf(repo, at)]);
      if (merged === tree) return true;
      // Squashed long ago, and changed since: right after it all files were as the branch had them.
      const own = await treeOf(repo, tip);
      const base = (await git(repo, ['merge-base', tip, at]).catch(() => '')).trim();
      if (base && (await treeOf(repo, base)) !== own && (await git(repo, ['log', '--format=%T', `${base}..${at}`])).split('\n').includes(own)) return true;
      // Taken over one by one, perhaps with a conflict solved: the changes keep when they were written and their subject.
      const lines = async (...args) => (await git(repo, ['log', '--no-merges', '--format=%at%x1f%s', ...args])).split('\n').filter(Boolean);
      const left = await lines('--right-only', '--cherry-pick', `${at}...${tip}`);
      if (!left.length) return true;
      const there = new Set(await lines(`--since=@${Math.min(...left.map(l => Number(l.split('\x1f')[0])))}`, at));
      return left.every(l => there.has(l));
    };
    contained.set(key, await compare());
    if (contained.size > 5000) contained.delete(contained.keys().next().value);
  }
  return contained.get(key);
};
