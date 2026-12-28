import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runHeavy} from './heavy.mjs';
import {holds} from './secret-guard.mjs';
import {git, SETTINGS} from './util.mjs';
import {workTemp} from './work-disk.mjs';

/**
 * Runs tests in a closed container on another machine, so that this Mac stays free: `huskyline far '{"what":"api tests"}' -- npx jest`.
 * What runs there is one commit, never the folder: no `.env`, nothing uncommitted. The container has no network, no folder of the
 * machine and no rights; its files are in memory and go with it. The machine belongs to its services: the container has the
 * lowest weight, half of the cores and only memory that is really left over. It is there only between `{"on":true}` and
 * `{"off":true}`, and one run at a time, as its name can be given once.
 */

const NAME = 'husky-tests';
const DOCKERFILE = fileURLToPath(new URL('far/Dockerfile', import.meta.url));
const {host, cpus, keepFree = 30, most = 24, minutes = 60, fine = []} = SETTINGS.farTests ?? {};
/** In GB. With less, a suite is only killed halfway. */
const LEAST = 8;

/** How the container itself ends when it could not begin. Test runners do not use these. */
const NO_ROOM = 95;
const NO_PACKAGES = 96;
const NOT_WHOLE = 97;

/** On the other machine: the volumes with packages. Their name is only ours. */
const VOLUMES = `docker volume ls -q | grep '^${NAME}-'`;

const quoted = text => `'${String(text).replaceAll("'", "'\\''")}'`;
const hash = text => createHash('sha256').update(text).digest('hex');

// --- What may leave this Mac ---

/** Shapes of real logins and keys, for `git grep -E`. A login for a made-up host is none. */
const SECRETS = [
  '-----BEGIN [A-Z ]*PRIVATE KEY-----[^-]{64}', '[sr]k_live_[0-9A-Za-z]{16,}', 'whsec_[0-9A-Za-z+/]{16,}', 'A[KS]IA[0-9A-Z]{16}', 'gh[pousr]_[0-9A-Za-z]{30,}', 'github_pat_[0-9A-Za-z_]{20,}',
  'glpat-[0-9A-Za-z_-]{16,}', 'xox[abeprs]-[0-9A-Za-z-]{20,}', 'AIza[0-9A-Za-z_-]{35}', 'sntry[su]_[0-9A-Za-z_=-]{20,}', 'ph[xc]_[0-9A-Za-z]{30,}', 'sk-(ant|proj)-[0-9A-Za-z_-]{16,}', 'npm_[0-9A-Za-z]{30,}',
  '[a-z][a-z0-9+]*://[^/:@[:space:]"\'`$<{]+:[^@[:space:]"\'`$<{]+@[A-Za-z0-9.-]+',
];
const NOBODY = /@(?:(?:[\w-]+\.)*(?:example(?:\.\w+)*|test|local|localhost|invalid)|127\.0\.0\.1|[\w-]+)$/i;

/** The files of a commit that would carry a secret along: {path, prints}. What was looked at and is made up stands in `fine` by its print. */
export const secretsIn = async (cwd, commit, allowed = fine) => {
  const found = new Map();
  const add = (path, print) => found.set(path, [...(found.get(path) ?? []), print]);
  for (const path of (await git(cwd, ['ls-tree', '-r', '-z', '--name-only', commit])).split('\0')) if (path && holds(path)) add(path, 'its name');
  // 1 is "nothing found", which is what is hoped for; any other failure must not pass for it.
  const hits = await git(cwd, ['grep', '-IzoE', ...SECRETS.flatMap(s => ['-e', s]), commit]).catch(error => {
    if (/^Command failed/.test(error.message)) return '';
    throw error;
  });
  for (const line of hits.split('\n').filter(Boolean)) {
    const [where, text = ''] = line.split('\0');
    const print = hash(text).slice(0, 16);
    if (!NOBODY.test(text) && !allowed.includes(print)) add(where.slice(commit.length + 1), print);
  }
  return [...found].map(([path, prints]) => ({path, prints: [...new Set(prints)]}));
};

/** A document can stay here, as no test needs it. Without a file of code the result would be about something else. */
const isDocument = path => /\.(?:md|mdx|txt)$/i.test(path);

/** The commit as an archive in `folder`. */
const pack = async (cwd, commit, folder, say) => {
  const secrets = await secretsIn(cwd, commit);
  const code = secrets.filter(s => !isDocument(s.path));
  if (code.length) throw new Error(`Not sent: this looks like a password or key in ${code.map(s => `${s.path} (${s.prints.join(', ')})`).join(', ')}. If it is made up, add what stands in brackets to "farTests.fine" in config.json`);
  if (secrets.length) say(`Left out, as it looks like it holds a password: ${secrets.map(s => s.path).join(', ')}`);
  const file = join(folder, 'commit.tar');
  await git(cwd, ['archive', '--format=tar', '-o', file, commit, '--', '.', ...secrets.map(s => `:(exclude,literal)${s.path}`)]);
  return {file, bytes: (await stat(file)).size};
};

// --- What runs on the other machine ---

/**
 * In the container: takes the commit, makes it a repo again (some tests ask git for the files), runs the command, and ends when
 * this side goes away or the time is up. A test that was killed for memory looks like a failed one, so that is said.
 */
const INSIDE = `[ -e node_modules/.complete ] || exit ${NO_PACKAGES}
head -c "$1" | tar -x -C /work || exit ${NOT_WHOLE}
git config --global core.compression 0; git config --global user.name tests; git config --global user.email tests@localhost
git init -q && git add -A && git commit -qm "$2"
exec 3<&0; (cat <&3 >/dev/null; kill -KILL -1) & exec 3<&-
limit=$3; shift 3
timeout -k 20 "$limit" "$@" </dev/null; code=$?
killed=$(awk '/^oom_kill /{print $2}' /sys/fs/cgroup/memory.events)
[ "$killed" = 0 ] || echo "$killed processes were ended as the memory here was used up ($(($(cat /sys/fs/cgroup/memory.max) >> 30)) GB), so a failure may only mean that. Try fewer workers" >&2
exit $code`;

/** The packages come in a room of their own: with network, but without letting any package run something. */
const FETCH = 'head -c "$1" | tar -x -C /work && npm ci --ignore-scripts --no-audit --no-fund --cache /tmp/npm';
/** Then their own scripts run, without network. */
const PREPARE = 'head -c "$1" | tar -x -C /work && npm rebuild --offline --foreground-scripts && touch node_modules/.complete';

/** What every container gets. How much memory is decided there, when it starts. */
const room = ({packages, network = 'none', writes = false}) => [
  '--rm', '-i', '--name', NAME, '--label', `${NAME}=1`, '--log-driver', 'none', '--init',
  '--network', network, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
  '--cpuset-cpus', cpus, '--cpu-shares', '2', '--pids-limit', '4096', '--oom-score-adj', '1000', '--ulimit', 'nofile=64000:64000',
  '--tmpfs', '/work:exec,size=2g,uid=10001,gid=10001', '--tmpfs', '/tmp:exec,size=6g,uid=10001,gid=10001', '--shm-size', '8g',
  // Tests read the clock as they would here.
  '-e', `TZ=${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
  '-v', `${packages}:/work/node_modules${writes ? '' : ':ro'}`,
].map(quoted).join(' ');

/**
 * Makes the container once its name is free and there is memory to spare, and starts it. One left behind by a restart of the
 * machine is cleared away after it was seen twice.
 */
const start = (options, command) => `
seen=0; told=
while :; do
  state=$(docker inspect -f '{{.State.Status}}' ${NAME} 2>/dev/null)
  if [ -z "$state" ]; then
    left=$(awk '/^MemAvailable/{print int($2/1048576)}' /proc/meminfo); gb=$((left - ${keepFree})); [ $gb -gt ${most} ] && gb=${most}
    if [ $gb -lt ${LEAST} ]; then echo "Only $left GB of memory are left there, and ${keepFree} GB stay free" >&2; exit ${NO_ROOM}; fi
    if out=$(docker create --memory "$gb"g --memory-swap "$gb"g ${options} ${NAME} ${command} 2>&1); then break; fi
    case "$out" in *'already in use'*) ;; *) echo "$out" >&2; exit ${NO_ROOM};; esac
  elif [ "$state" = created ] || [ "$state" = exited ] || [ "$state" = dead ]; then
    seen=$((seen + 1)); [ $seen -ge 2 ] && docker rm ${NAME} >/dev/null 2>&1
  else
    seen=0; [ -z "$told" ] && echo 'Waiting: another run is going on there' >&2; told=1
  fi
  sleep 3
done
exec docker start -ai ${NAME}`;

const ssh = (script, {stdin = 'ignore', stdout = 'inherit', stderr = 'inherit'} = {}) =>
  spawn('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=8', host, script], {stdio: [stdin, stdout, stderr]});
const ended = child => new Promise((done, fail) => child.on('error', fail).on('exit', (code, signal) => done(signal ? 255 : code)));
/** Gives what it printed; both kinds of output together when it failed. */
const ask = async script => {
  const child = ssh(script, {stdout: 'pipe', stderr: 'pipe'});
  let out = '';
  let err = '';
  child.stdout.on('data', d => (out += d));
  child.stderr.on('data', d => (err += d));
  return {code: await ended(child), out: out.trim(), err: err.trim()};
};

/** Sends the archive and then holds the line open: the container ends when it closes. */
const send = async (script, {file, bytes}) => {
  const child = ssh(script, {stdin: 'pipe'});
  // It may refuse before it has read everything.
  child.stdin.on('error', () => {});
  const from = createReadStream(file, {end: bytes - 1});
  from.pipe(child.stdin, {end: false});
  const stop = () => child.kill('SIGTERM');
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, stop);
  try {
    return await ended(child);
  } finally {
    from.destroy();
    for (const signal of signals) process.off(signal, stop);
  }
};

const inside = (script, ...args) => ['bash', '-c', script, NAME, ...args].map(quoted).join(' ');

// --- The commands ---

const needsHost = () => {
  if (!host || !cpus) throw new Error('No other machine is set up for tests: "farTests": {"host":"…","cpus":"…"} in config.json');
};

/** Whether tests can run there now, or why not. */
export const farState = async () => {
  needsHost();
  const {code, out, err} = await ask(`docker image inspect -f ok ${NAME} 2>/dev/null; docker ps --filter name=^${NAME}$ --format 'running {{.RunningFor}}'`);
  if (code === 255) return {there: false, why: `${host} does not answer${/denied|verification/i.test(err) ? ` (${err.split('\n').at(-1)})` : ''}`};
  if (!out.startsWith('ok')) return {there: false, why: `tests are switched off on ${host}`};
  return {there: true, running: out.split('\n')[1] ?? null};
};

/** Makes the image. Nothing runs afterwards until somebody asks for a run. */
export const farOn = async () => {
  needsHost();
  // The one before it goes, as nobody else has images with this label.
  const child = ssh(`docker build --cpuset-cpus ${quoted(cpus)} --cpu-shares 2 --memory 8g -t ${NAME} - && docker image prune -f --filter label=${NAME}`, {stdin: 'pipe'});
  child.stdin.end(await readFile(DOCKERFILE));
  if (await ended(child)) throw new Error('The image could not be made');
  return farState();
};

/** Ends a run and takes away everything this ever put there. It is found by its own name and label, so nothing of anybody else is touched. */
export const farOff = async () => {
  needsHost();
  const {code, out, err} = await ask(`docker rm -f ${NAME} >/dev/null 2>&1
${VOLUMES} | xargs -r docker volume rm >/dev/null
docker image rm ${NAME} node:22-bookworm >/dev/null 2>&1; docker image prune -f --filter label=${NAME} >/dev/null
docker ps -aq --filter label=${NAME}; ${VOLUMES}; docker image ls -q --filter label=${NAME}`);
  if (code || out) throw new Error(`Not all of it is gone on ${host}: ${[out, err].filter(Boolean).join(' ') || `ssh ended with ${code}`}`);
  return {off: true, host};
};

/** Fetches the packages of a lockfile into a volume, once. */
const fetchPackages = async ({cwd, commit, packages, folder, say}) => {
  say(`Fetching the packages on ${host}, once for this lockfile`);
  const file = join(folder, 'packages.tar');
  await git(cwd, ['archive', '--format=tar', '-o', file, commit, '--', 'package.json', 'package-lock.json']);
  const what = {file, bytes: (await stat(file)).size};
  for (const [script, network] of [[FETCH, 'bridge'], [PREPARE, 'none']]) {
    const code = await send(start(room({packages, network, writes: true}), inside(script, what.bytes)), what);
    if (code) throw new Error(`The packages could not be fetched on ${host} (${code})`);
  }
  // Older lockfiles are not needed again soon. One still in use stays, as docker refuses.
  await ask(`${VOLUMES} | grep -vx ${packages} | xargs -r docker volume inspect -f '{{.CreatedAt}} {{.Name}}' | sort -r | tail -n +2 | cut -d' ' -f2 | xargs -r docker volume rm`);
};

/** Runs `command` on `commit` there, and here when the other machine cannot be had. Gives the command's exit code. */
export const runFar = async ({what, commit, command, cwd = process.cwd(), say = text => console.error(text), here = runHeavy}) => {
  if (!what?.trim()) throw new Error('Say what it is, in "what"');
  if (!command?.length) throw new Error('Give the command after --, like: far \'{"what":"api tests"}\' -- npx jest --maxWorkers=16');
  const [head, sha, changed] = await Promise.all([git(cwd, ['rev-parse', 'HEAD']), git(cwd, ['rev-parse', '--verify', `${commit ?? 'HEAD'}^{commit}`]), git(cwd, ['status', '--porcelain', '--', '.'])]).then(all => all.map(s => s.trim()));
  if (changed && !commit) throw new Error(`Only a commit is sent, and this folder has changes that are not in one:\n${changed.split('\n').slice(0, 8).join('\n')}\nCommit them, or name the commit to test: "commit":"HEAD"`);
  const onMac = why => {
    if (changed || head !== sha) throw new Error(`Not run: ${why}, and this folder is not at ${sha.slice(0, 8)}, so running here would test something else`);
    say(`Running on this Mac instead: ${why}`);
    return here({kind: 'suite', what, command, cwd});
  };
  const state = await farState();
  if (!state.there) return onMac(state.why);
  const folder = await mkdtemp(join((await workTemp().catch(() => null)) ?? tmpdir(), 'far-'));
  try {
    const lock = await git(cwd, ['show', `${sha}:./package-lock.json`]);
    const packages = `${NAME}-${hash(lock + (await readFile(DOCKERFILE, 'utf8'))).slice(0, 12)}`;
    const archive = await pack(cwd, sha, folder, say);
    say(`Running ${sha.slice(0, 8)} of ${basename(cwd)} on ${host}`);
    const settings = command.findIndex(word => !/^[A-Za-z_]\w*=/.test(word));
    const words = settings > 0 ? ['env', ...command] : command;
    const go = () => send(start(room({packages}), inside(INSIDE, archive.bytes, sha, `${minutes}m`, ...words)), archive);
    let code = await go();
    if (code === NO_PACKAGES) {
      await fetchPackages({cwd, commit: sha, packages, folder, say});
      code = await go();
    }
    if (code === NO_ROOM) return await onMac(`${host} has no room for it now`);
    if (code === 255 || code === NOT_WHOLE) say(`The connection to ${host} was lost, so this says nothing about the tests`);
    if (code === 137) say('Ended from outside: it needed more memory than it may have, or it was switched off');
    if (code === 124) say(`Ended after ${minutes} minutes, the most one run may take`);
    return code;
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
};
