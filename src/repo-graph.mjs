import {within} from './evidence.mjs';

const SEP = '\x1f';
const END = '\x1e';

/**
 * All commits and names of a repo, read with one program and kept in memory: what is in what is worked out from that, instead of asking git each
 * time. Read anew only when a name moved, which is looked up at most once within `fresh`.
 */
export const createGraphs = ({git, now, fresh}) => {
  const all = new Map();
  const read = async (repo, names, before) => {
    if (before?.names === names) return before;
    const refs = new Map(names.split('\n').filter(Boolean).map(l => l.split(' ')));
    const commits = new Map((await git(repo, ['log', '--all', `--format=%H${SEP}%P${SEP}%at${SEP}%s${SEP}%B${END}`])).split(END).map(l => l.trimStart()).filter(Boolean).map(l => {
      const [id, parents, at, subject, words] = l.split(SEP);
      return [id, {id, parents: parents.split(' ').filter(Boolean), at: Number(at), subject, words}];
    }));
    const from = starts => {
      const found = new Set(starts.filter(id => commits.has(id)));
      for (const id of found) for (const p of commits.get(id)?.parents ?? []) found.add(p);
      return found;
    };
    const ups = new Map();
    const list = [...commits.values()];
    let held;
    return {
      names, refs, commits,
      /** Everything a commit is built on, and itself. */
      up: async id => {
        if (!ups.has(id)) ups.set(id, commits.has(id) ? from([id]) : git(repo, ['rev-list', id]).then(t => new Set(t.split('\n'))));
        return ups.get(id);
      },
      /** What some branch still has. */
      held: () => (held ??= from([...refs].filter(([name]) => /^refs\/(?:heads|remotes)\//.test(name)).map(([, id]) => id))),
      full: id => (commits.has(id) ? id : /^[0-9a-f]{7,39}$/.test(id) ? list.find(c => c.id.startsWith(id))?.id : undefined),
      reverts: list.filter(c => c.subject.startsWith('Revert "') || c.words.includes('This reverts commit ')),
      merges: list.filter(c => c.parents.length > 1),
    };
  };
  return repo => {
    const before = all.get(repo);
    if (before && within(before.at, fresh, now())) return before.value;
    const value = (async () => read(repo, await git(repo, ['for-each-ref', '--format=%(refname) %(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)']), await before?.value.catch(() => null)))();
    all.set(repo, {at: now(), value});
    value.catch(() => all.delete(repo));
    return value;
  };
};
