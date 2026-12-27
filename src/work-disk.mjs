import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {existsSync, lstatSync, statSync} from 'node:fs';
import {chmod, mkdir, readdir, readFile, readlink, rmdir, symlink, unlink, writeFile} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {readJsonFile, writePrivate} from './files.mjs';
import {DATA_DIR, expand, git, HOME, OWNER, run, SETTINGS, WORK_MOUNT} from './util.mjs';

/**
 * A volume of its own for what agents make and throw away: code copies, test runs, builds. Time Machine makes a snapshot of the whole
 * main volume every hour, and what was deleted stays in those for a day, which can be hundreds of GB. The volume shares the free room of the
 * disk, so it has no size of its own. It is encrypted, as copies hold settings with logins; its password was made at random, is only in
 * the login keychain and is never shown. A small job unlocks it at login, as only root may choose where and when else.
 */
const FILE = join(DATA_DIR, 'work-disk.json');
const JOB = 'app.huskyline.work-disk';
const SERVICE = 'huskyline-work-disk';
const HELPER = join(HOME, '.local/share/huskyline/work-disk.sh');
const PLIST = join(HOME, `Library/LaunchAgents/${JOB}.plist`);
const GB = 1e9;

/** What a program needs to know comes in on its input: arguments can be seen by every program. */
const given = (command, args, input) => new Promise((done, fail) => {
  const child = spawn(command, args, {stdio: ['pipe', 'pipe', 'pipe']});
  let said = '';
  child.stdout.on('data', d => (said += d));
  child.stderr.resume();
  child.on('error', fail);
  // What it said is left out, as it may be the password.
  child.on('close', code => (code === 0 ? done(said) : fail(new Error(`${command.split('/').at(-1)} ${args[0]} did not work`))));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
});

const xml = text => text.replace(/[&<>]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;'})[c]);

/** Only plain tools of the system: a job of launchd may not read Documents, where this code lies. */
const helper = ({uuid, mount}) => `#!/bin/sh
# Unlocks the volume agents work on. Written by Huskyline (src/work-disk.mjs).
if /sbin/mount | /usr/bin/grep -qF " on ${mount} ("; then exit 0; fi
/usr/bin/security find-generic-password -s ${SERVICE} -a ${uuid} -w | /usr/bin/tr -d '\\n' | /usr/sbin/diskutil quiet apfs unlockVolume ${uuid} -stdinpassphrase \\
  || /usr/sbin/diskutil quiet mount ${uuid}
/sbin/mount | /usr/bin/grep -qF " on ${mount} (" || { echo "$(/bin/date) the work disk did not come up"; exit 1; }
`;

const plist = () => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${JOB}</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${xml(HELPER)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>60</integer>
  <key>StandardErrorPath</key><string>${xml(join(DATA_DIR, 'work-disk.log'))}</string>
  <key>StandardOutPath</key><string>${xml(join(DATA_DIR, 'work-disk.log'))}</string>
</dict></plist>
`;

const known = () => readJsonFile(FILE, null);
const FOLDERS = (SETTINGS.workDisk?.folders ?? []).map(expand);

/** Makes the volume, once. When its password cannot be kept, the empty volume goes again. */
export const makeWorkDisk = async ({name = 'Agents'} = {}) => {
  if (!/^[A-Za-z][\w-]{0,30}$/.test(name)) throw new Error('A plain name, please');
  if ((await known()) || existsSync(`/Volumes/${name}`)) throw new Error('There is one already');
  const container = (await run('/usr/sbin/diskutil', ['info', '/System/Volumes/Data'])).match(/APFS Container:\s+(disk\d+)/)?.[1];
  if (!container) throw new Error('The disk of this Mac is not APFS');
  const password = randomBytes(32).toString('hex');
  const mount = `/Volumes/${name}`;
  await given('/usr/sbin/diskutil', ['apfs', 'addVolume', container, 'APFS', name, '-stdinpassphrase'], password);
  try {
    const uuid = (await run('/usr/sbin/diskutil', ['info', mount])).match(/Volume UUID:\s+([0-9A-F-]{36})/)[1];
    await given('/usr/bin/security', ['-i'], `add-generic-password -s ${SERVICE} -a ${uuid} -l "${name}" -w ${password}\n`);
    const kept = await given('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', uuid, '-w'], '');
    if (kept.trim() !== password) throw new Error('Its password could not be kept in the keychain');
    const disk = {name, uuid, mount};
    await mkdir(DATA_DIR, {recursive: true, mode: 0o700});
    await writePrivate(FILE, disk);
    return disk;
  } catch (error) {
    await run('/usr/sbin/diskutil', ['apfs', 'deleteVolume', mount], {allowFailure: true});
    throw error;
  }
};

/** Installs the job that unlocks it at login, and again within a minute when it went away. */
export const installWorkDisk = async () => {
  const disk = await known();
  if (!disk) throw new Error('There is no work disk yet');
  await mkdir(join(HELPER, '..'), {recursive: true});
  await writeFile(HELPER, helper(disk));
  await chmod(HELPER, 0o700);
  await writeFile(PLIST, plist());
  const domain = `gui/${process.getuid()}`;
  await run('/bin/launchctl', ['bootout', `${domain}/${JOB}`], {allowFailure: true});
  await run('/bin/launchctl', ['bootstrap', domain, PLIST]);
  return {job: JOB, helper: HELPER};
};

/** Opens it now, as the job does at login. */
export const openWorkDisk = () => run('/bin/sh', [HELPER]);
/** Whether something is mounted there, and not only a folder of that name. */
export const isMounted = mount => {
  const [here, above] = [mount, dirname(mount)].map(path => statSync(path, {throwIfNoEntry: false})?.dev);
  return here !== undefined && here !== above;
};

const snapshotsOf = async mount => (await run('/usr/bin/tmutil', ['listlocalsnapshots', mount], {allowFailure: true})).split('\n').filter(l => l.startsWith('com.apple.TimeMachine.'));

/** Itself, not what a link leads to. */
const isFolder = path => Boolean(lstatSync(path, {throwIfNoEntry: false})?.isDirectory());
/** Where a link leads; nothing for what is no link. */
const leadsTo = path => readlink(path).catch(() => '');

/** How it stands, or null when this Mac has none. `links` are the folders that should lead to it and do not. */
export const workDisk = async ({disk, folders = FOLDERS} = {}) => {
  disk ??= await known();
  if (!disk) return null;
  const mounted = isMounted(disk.mount);
  const wrong = [];
  for (const folder of folders) if (!(await leadsTo(folder)).startsWith(`${disk.mount}/`)) wrong.push(folder);
  if (!mounted) return {...disk, mounted, wrong};
  const [snapshots, left, use] = await Promise.all([
    snapshotsOf(disk.mount),
    run('/usr/bin/tmutil', ['isexcluded', disk.mount], {allowFailure: true}),
    run('/usr/sbin/diskutil', ['info', disk.uuid], {allowFailure: true}),
  ]);
  return {...disk, mounted, wrong, excluded: left.includes('[Excluded]') || (left.includes('[Included]') ? false : null), snapshots: snapshots.length, usedGb: Math.round(Number(use.match(/Volume Used Space:.*?\((\d+) Bytes\)/)?.[1] ?? NaN) / GB)};
};

export const WORK_DISK_SEEN = 'work-disk-seen.json';
/** So much on it is more than a week of work left there. */
const MOST_GB = 300;
/** What is wrong with it, for whoever looks after the Mac. */
export const workDiskProblems = ({name, mount, mounted, wrong = [], excluded, snapshots, usedGb}) => [
  !mounted && {key: 'gone', say: {urgent: true, text: `The volume “${name}” for agents' work is not there, so their code copies cannot be reached`, action: `Run \`launchctl kickstart gui/$(id -u)/${JOB}\` and look into work-disk.log`}},
  mounted && excluded === false && {key: 'included', say: {text: `Time Machine takes the volume “${name}” into its snapshots, so what is deleted there stays for a day`, action: `Ask ${OWNER} to leave it out: System Settings > General > Time Machine > Options…, “+”, “${name}”, “Exclude”`}},
  mounted && excluded && snapshots > 0 && {key: 'snapshots', say: {text: `${snapshots} ${snapshots === 1 ? 'snapshot still holds' : 'snapshots still hold'} what was deleted on “${name}”`, action: 'They go by themselves within a day. If their number grows, the volume is not left out after all'}},
  mounted && usedGb > MOST_GB && {key: 'full', say: {text: `Agents' work on “${name}” takes ${usedGb} GB`, action: 'Run the cleanup, and see which job leaves the most in ' + mount}},
  mounted && excluded && wrong.length > 0 && {key: 'links', say: {text: `Not on the volume “${name}”, though they should be: ${wrong.join(', ')}`, action: 'Run `huskyline workDisk \'{"do":"switch"}\'` in a quiet moment'}},
].filter(Boolean);

/** Every hour, for the warnings. */
export const lookAtWorkDisk = async ({folder = DATA_DIR, look = workDisk} = {}) => {
  const found = await look();
  if (found) await writePrivate(join(folder, WORK_DISK_SEEN), {at: Date.now(), ...found});
};

/** Where tests and builds throw what they need for a moment: on the volume, once agents' folders are there. Null leaves it to the Mac. */
export const workTemp = async (folders = FOLDERS, mounted = isMounted) => {
  for (const folder of folders) {
    const mount = dirname((await leadsTo(folder)) || '/');
    if (mount === '/' || !mounted(mount)) continue;
    const temp = join(mount, 'tmp');
    await mkdir(temp, {recursive: true, mode: 0o700});
    return temp;
  }
  return null;
};

/** The folders that lead nowhere now, because the volume is away. */
export const foldersAway = (folders = FOLDERS) => folders.filter(folder => !existsSync(folder) && lstatSync(folder, {throwIfNoEntry: false})?.isSymbolicLink());

/** Why a command must not run now: with the volume away, nothing it writes to the folders of agents would arrive. Null when all is well. */
export const workDiskAway = (command, cwd, folders = FOLDERS) => {
  const away = foldersAway(folders);
  if (!away.length) return null;
  const names = [...away.flatMap(f => ['', '~', '$HOME', '${HOME}'].map(home => (home ? f.replace(HOME, home) : f))), ...(WORK_MOUNT ? [WORK_MOUNT] : [])];
  // The old folder beside it only begins the same, and is still there.
  const uses = text => names.find(name => new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`).test(text));
  const used = uses(command) ?? uses(cwd ?? '');
  if (!used) return null;
  return `The volume for agents' work is not there, so ${used} leads nowhere. Stop, write nothing elsewhere in its place, and tell the lead. It is opened again within a minute: launchctl kickstart gui/$(id -u)/${JOB}`;
};

/**
 * Git keeps the full path of each worktree, and each worktree that of its repo. Both have to be the real ones, or removing a copy would
 * leave half of it. `was` is how `folder` was called when git last wrote them down.
 */
const repairWorktrees = async (folder, was) => {
  const problems = [];
  const clones = [];
  const copies = [];
  const walk = async (path, left) => {
    const entries = await readdir(path, {withFileTypes: true}).catch(() => []);
    const own = entries.find(e => e.name === '.git');
    if (own?.isDirectory()) clones.push(path);
    // A submodule has such a file too, which is relative and right.
    else if (own?.isFile() && /\/worktrees\/[^/]+\s*$/.test(await readFile(join(path, '.git'), 'utf8').catch(() => ''))) copies.push(path);
    // Claude keeps copies of a copy inside it.
    if (own) return walk(join(path, '.claude/worktrees'), 1);
    if (!left) return;
    for (const e of entries) if (e.isDirectory() && e.name !== 'node_modules') await walk(join(path, e.name), left - 1);
  };
  await walk(folder, 6);
  const repair = (repo, paths) => git(repo, ['worktree', 'repair', ...paths]).catch(error => problems.push(`${repo}: ${error.message}`));
  // Clones first: their worktrees cannot even name them until then.
  for (const repo of clones) {
    const names = await readdir(join(repo, '.git/worktrees')).catch(() => []);
    const paths = await Promise.all(names.map(n => readFile(join(repo, '.git/worktrees', n, 'gitdir'), 'utf8').then(text => dirname(text.trim()), () => null)));
    const now = paths.filter(Boolean).map(p => (p.startsWith(`${was}/`) ? folder + p.slice(was.length) : p)).filter(existsSync);
    if (now.length) await repair(repo, now);
  }
  for (const path of copies) await repair(path, [path]);
  return problems;
};

/** Both change names in one step, so that there is no moment at which either is missing. Node has no word for it. */
const SWAP = `ObjC.import('stdlib'); ObjC.bindFunction('renamex_np', ['int', ['char *', 'char *', 'unsigned int']]); $.renamex_np($.getenv('WB_ONE'), $.getenv('WB_OTHER'), 2)`;
const swap = async (one, other) => {
  const said = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SWAP], {env: {WB_ONE: one, WB_OTHER: other}});
  if (said.trim() !== '0') throw new Error(`${one} and ${other} could not change places`);
};

/** Links from the volume to all that lies in the old folder. Tells what was made anew on the volume under a name that is taken. */
const linkAll = async (main, place, from = main) => {
  const problems = [];
  // All at once: whatever has no link yet can be made a second time by somebody.
  await Promise.all((await readdir(from)).map(async name => {
    const target = join(main, name);
    await symlink(target, join(place, name)).catch(async error => {
      if (error.code !== 'EEXIST') throw error;
      if ((await leadsTo(join(place, name))) !== target) problems.push(`${name} is both in ${main} and on the volume`);
    });
  }));
  return problems;
};

/**
 * From now on what is made in `folder` lands on the volume. Nothing in there is copied or lost: the old folder stays where it is, under the name
 * `<folder>.main`, on the main volume and in its snapshots, and a link on the volume keeps every path as it was. So what must not be
 * lost, such as reports, stays safe too. Programs go on working, as an open folder does not mind its name. Broken off, it can be run again.
 */
export const switchFolder = async (folder, {disk}) => {
  const main = `${folder}.main`;
  const place = join(disk.mount, basename(folder));
  if ((await leadsTo(folder)) !== place) {
    if (!isFolder(folder)) throw new Error(`${folder} is a link to somewhere else`);
    if (![place, ''].includes(await leadsTo(main)) || isFolder(main)) throw new Error(`${main} is there already`);
    await mkdir(place, {recursive: true, mode: 0o700});
    const [taken] = await linkAll(main, place, folder);
    if (taken) throw new Error(`Nothing was changed: ${taken}`);
    if (!(await leadsTo(main))) await symlink(place, main);
    await swap(folder, main);
  }
  if (!isFolder(main)) throw new Error(`${main} is not there`);
  // What was made and deleted meanwhile.
  const problems = await linkAll(main, place);
  await pruneLinks({disk, folders: [folder]});
  return {folder, place, main, problems: [...problems, ...(await repairWorktrees(main, folder))]};
};

/** Back to how it was. Only while nothing but links lies on the volume, as work made there since would be left behind. */
export const switchBack = async (folder, {disk}) => {
  const main = `${folder}.main`;
  const place = join(disk.mount, basename(folder));
  const made = async () => {
    const names = await readdir(place);
    const old = await Promise.all(names.map(async name => (await leadsTo(join(place, name))) === join(main, name)));
    return {own: names.filter((_, i) => !old[i]), old: names.filter((_, i) => old[i])};
  };
  if ((await leadsTo(folder)) === place && isFolder(main)) {
    const {own} = await made();
    if (own.length) throw new Error(`Made on the volume since, so move these first: ${own.join(', ')}`);
    await swap(folder, main);
  } else if (!isFolder(folder) || isFolder(main)) throw new Error(`${folder} was not switched`);
  // From here on also when an earlier time was broken off.
  if ((await leadsTo(main)) === place) await unlink(main);
  if (!existsSync(place)) return {folder, problems: []};
  const problems = await repairWorktrees(folder, main);
  const left = await made();
  for (const name of left.old) await unlink(join(place, name));
  if (left.own.length) problems.push(`Made on the volume meanwhile, and still in ${place}: ${left.own.join(', ')}`);
  else await rmdir(place);
  return {folder, problems};
};

/** Takes away the links to old folders that are gone. Gives how many. */
export const pruneLinks = async ({disk, folders = FOLDERS} = {}) => {
  disk ??= await known();
  let gone = 0;
  for (const folder of disk ? folders : []) {
    const place = join(disk.mount, basename(folder));
    // Without the old folder itself every link would look dead.
    if (!isFolder(`${folder}.main`)) continue;
    for (const name of await readdir(place).catch(() => [])) {
      const target = await leadsTo(join(place, name));
      if (target !== join(`${folder}.main`, name) || lstatSync(target, {throwIfNoEntry: false})) continue;
      await unlink(join(place, name));
      gone++;
    }
  }
  return gone;
};

/** `huskyline workDisk`: how it stands, or `do`: "make", "install", "switch" or "back". */
export const workDiskCommand = async ({do: what, folder} = {}) => {
  if (!what) return (await workDisk()) ?? 'This Mac has no volume for work. It needs none; how to make one stands under "workDisk" in the settings page of the docs';
  // Nothing on this Mac is made or moved before the owner has named the volume in the settings.
  if (!WORK_MOUNT) throw new Error(`This part is off. It makes a volume of its own for agents' work. To turn it on, set "workDisk": {"name": "Agents", "folders": ["~/.cache/huskyline-tasks"]} in the settings, and run this again`);
  if (what === 'make') return {...(await makeWorkDisk({name: basename(WORK_MOUNT)})), ...(await installWorkDisk())};
  if (what === 'install') return installWorkDisk();
  if (what !== 'switch' && what !== 'back') throw new Error('`do` is "make", "install", "switch" or "back"');
  const disk = await workDisk();
  if (!disk?.mounted) throw new Error('The volume is not there');
  if (what === 'switch' && !disk.excluded) throw new Error('Time Machine still takes the volume into its snapshots, so nothing would be won yet');
  // All of them, also one that is a link already: a switch that was broken off is finished that way.
  const folders = folder ? [expand(folder)] : FOLDERS;
  if (folders.some(f => !FOLDERS.includes(f))) throw new Error(`Only the folders of "workDisk" in the settings: ${FOLDERS.join(', ')}`);
  const done = [];
  for (const one of folders) done.push(await (what === 'switch' ? switchFolder : switchBack)(one, {disk}));
  return done;
};
