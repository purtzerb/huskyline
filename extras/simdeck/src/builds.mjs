import {spawn} from 'node:child_process';
import {existsSync, openSync, readFileSync, readdirSync} from 'node:fs';
import {mkdir, rename, rm, statfs} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {basename, join} from 'node:path';
import {envFor} from './project.mjs';
import {saved, save} from './store.mjs';
import {DATA_DIR, run} from './util.mjs';

const BUILD_DIR = join(DATA_DIR, 'builds');
const MIN_FREE_GB = 8;
const BUILD_TIMEOUT = 45 * 60_000;

/** A hash of the native side of an app: JavaScript edits leave it alone, a new native package does not. */
const fingerprint = async (app, platform) => {
  if (!app.expo) return null;
  const expo = createRequire(join(app.root, 'package.json')).resolve('expo/package.json');
  const module = createRequire(expo).resolve('@expo/fingerprint');
  const script = `require(${JSON.stringify(module)}).createFingerprintAsync(process.cwd(),{platforms:[${JSON.stringify(platform)}],silent:true}).then(f=>console.log('\\n'+f.hash))`;
  const out = await run('node', ['-e', script], {cwd: app.root, env: envFor(app.root), timeout: 60_000});
  return out.trim().split('\n').at(-1);
};

const cached = (id, platform, hash) => {
  const file = join(BUILD_DIR, `${id}-${hash}.${platform === 'ios' ? 'app' : 'apk'}`);
  return hash && {file, exists: existsSync(file)};
};

// Reinstalling an app moves it, so the path tells whether a noted install is still the one on the device.
const remember = async (device, hash) => {
  if (!hash) return;
  saved.installs[`${device.id} ${device.appId}`] = {path: await device.installedPath(), hash};
  save();
};

/**
 * Makes sure a debug build is on the device. Returns {ready}, with a note when it may be out of date,
 * or {ready: false} when only a native build can help.
 */
export const ensureInstalled = async (app, device) => {
  const [path, hash] = await Promise.all([device.installedPath(), fingerprint(app, device.platform).catch(() => null)]);
  const debuggable = path && (await device.debuggable(path));
  const noted = saved.installs[`${device.id} ${device.appId}`];
  const current = path && noted?.path === path ? noted.hash : null;
  if (debuggable && hash && current === hash) return {ready: true};
  if (path && !debuggable)
    throw new Error(`${device.name} has a release build of this app, which someone may be using. Choose another device, or use the build tool to replace it.`);
  const copy = cached(device.appId, device.platform, hash);
  if (copy?.exists) {
    await device.install(copy.file);
    await remember(device, hash);
    return {ready: true, note: 'Installed a saved build that matches this native code'};
  }
  if (!path) return {ready: false};
  if (current) return {ready: true, note: 'Native code changed since the installed build. Use the build tool to update it.'};
  return {ready: true, note: 'This build was made outside Simdeck. If native code changed since, use the build tool.'};
};

const xcodeProject = dir => readdirSync(dir).find(f => f.endsWith('.xcodeproj'));

/** CocoaPods leaves a copy of the lock file next to what it installed. */
const podsMatch = dir => {
  const [wanted, installed] = ['Podfile.lock', 'Pods/Manifest.lock'].map(f => join(dir, f));
  return existsSync(wanted) && existsSync(installed) && readFileSync(wanted, 'utf8') === readFileSync(installed, 'utf8');
};

const step = (app, log, command, args, cwd = app.root) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {cwd, env: envFor(app.root), detached: true, stdio: ['ignore', log.fd, log.fd]});
    const timer = setTimeout(() => process.kill(-child.pid, 'SIGTERM'), BUILD_TIMEOUT);
    child.once('error', reject);
    child.once('exit', code => {
      clearTimeout(timer);
      if (code === 0) return resolve();
      const lines = readFileSync(log.file, 'utf8').trim().split('\n');
      const errors = lines.filter(l => /error:|\bFAILED\b|What went wrong|❌/i.test(l)).slice(0, 8);
      reject(new Error(`${(errors.length ? errors : lines.slice(-12)).join('\n')}\nFull log: ${log.file}`));
    });
  });

/** Compiles the app for one device, installs it there and keeps a copy for other worktrees and devices. */
export const build = async (app, device) => {
  const {platform, id} = device;
  const disk = await statfs(DATA_DIR);
  const free = (disk.bavail * disk.bsize) / 1e9;
  if (free < MIN_FREE_GB) throw new Error(`Only ${free.toFixed(0)} GB of disk is free; a build needs about ${MIN_FREE_GB} GB`);
  const file = join(DATA_DIR, `build-${basename(app.root)}-${platform}.log`);
  const log = {file, fd: openSync(file, 'w')};

  // Xcode and Gradle are called directly: the Expo and React Native tools pick an emulator by name, which
  // two can share, and end by raising the Simulator window, which fails in the background.
  const dir = join(app.root, platform);
  const generated = platform === 'ios' ? existsSync(dir) && xcodeProject(dir) : existsSync(join(dir, 'gradlew'));
  if (!generated) await step(app, log, app.cli('expo'), ['prebuild', '--platform', platform, '--no-install']);
  if (platform === 'ios') {
    if (!podsMatch(dir)) await step(app, log, 'pod', ['install'], dir);
    const name = xcodeProject(dir).replace(/\.xcodeproj$/, '');
    const target = [
      '-workspace', `${name}.xcworkspace`, '-scheme', name, '-configuration', 'Debug',
      '-destination', `id=${id}`, 'COMPILER_INDEX_STORE_ENABLE=NO',
    ];
    await step(app, log, 'xcodebuild', [...target, '-quiet', 'build'], dir);
    const settings = JSON.parse(await run('xcodebuild', [...target, '-showBuildSettings', '-json'], {cwd: dir, env: envFor(app.root), timeout: 120_000}));
    const {BUILT_PRODUCTS_DIR, FULL_PRODUCT_NAME} = settings.find(s => s.target === name).buildSettings;
    await device.install(join(BUILT_PRODUCTS_DIR, FULL_PRODUCT_NAME));
  } else {
    await step(app, log, './gradlew', ['app:assembleDebug', `-PreactNativeArchitectures=${await device.abi()}`], dir);
    const out = join(dir, 'app/build/outputs/apk/debug');
    await device.install(join(out, readdirSync(out).find(f => f.endsWith('.apk'))));
  }

  // Building can generate native files, so the hash that counts is the one from afterwards.
  const hash = await fingerprint(app, platform).catch(() => null);
  await remember(device, hash);
  const copy = cached(device.appId, platform, hash);
  if (!copy || copy.exists) return;
  await mkdir(BUILD_DIR, {recursive: true});
  for (const old of readdirSync(BUILD_DIR))
    if (old.startsWith(`${device.appId}-`) && old.endsWith(platform === 'ios' ? '.app' : '.apk'))
      await rm(join(BUILD_DIR, old), {recursive: true});
  const partial = `${copy.file}.partial`;
  await device.copyInstalled(partial);
  await rename(partial, copy.file);
};
