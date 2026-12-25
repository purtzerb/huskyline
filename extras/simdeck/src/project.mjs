import {existsSync, readFileSync, readdirSync, realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, join, relative} from 'node:path';
import {SDK, run} from './util.mjs';

const SKIP = /^(\.|node_modules$|ios$|android$|build$|dist$|Pods$)/;
const MAX_DEPTH = 4;

const packageOf = dir => {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
};
const isApp = dir =>
  Boolean(packageOf(dir)?.dependencies?.['react-native']) &&
  ['app.json', 'app.config.ts', 'app.config.js', 'ios', 'android'].some(f => existsSync(join(dir, f)));

const appsBelow = (dir, depth = 0) => {
  if (isApp(dir)) return [dir];
  if (depth === MAX_DEPTH) return [];
  return readdirSync(dir, {withFileTypes: true})
    .filter(e => e.isDirectory() && !SKIP.test(e.name))
    .flatMap(e => appsBelow(join(dir, e.name), depth + 1));
};

/** The React Native app a folder belongs to: the one around it, or the only one inside its repo. */
export const locate = from => {
  const start = realpathSync(from);
  let top = start;
  for (let dir = start; dir !== homedir() && dir !== dirname(dir); dir = dirname(dir)) {
    if (isApp(dir)) return dir;
    if (existsSync(join(dir, '.git'))) {
      top = dir;
      break;
    }
  }
  if (top === homedir() || homedir().startsWith(top + '/')) throw new Error(`Open an app's folder first; ${start} is not inside one`);
  const found = appsBelow(top);
  if (found.length === 1) return found[0];
  if (!found.length) throw new Error(`There is no React Native app in ${top}`);
  throw new Error(`${top} holds several apps. Call start with "project" set to one of: ${found.map(f => relative(top, f)).join(', ')}`);
};

const firstMatch = (file, pattern) => (existsSync(file) ? readFileSync(file, 'utf8').match(pattern)?.[1] : undefined);

const nativeIds = root => {
  const project = existsSync(join(root, 'ios')) && readdirSync(join(root, 'ios')).find(f => f.endsWith('.xcodeproj'));
  const gradle = ['build.gradle', 'build.gradle.kts'].map(f => join(root, 'android/app', f)).find(existsSync);
  return {
    ios: project ? firstMatch(join(root, 'ios', project, 'project.pbxproj'), /PRODUCT_BUNDLE_IDENTIFIER = "?([\w.-]+)"?;/) : undefined,
    android: gradle ? firstMatch(gradle, /applicationId\s*=?\s*["']([\w.]+)["']/) : undefined,
  };
};

const bin = (root, name) => {
  for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) {
    const file = join(dir, 'node_modules/.bin', name);
    if (existsSync(file)) return file;
  }
  throw new Error(`Install the app's packages first: ${name} is missing from ${root}`);
};

/** The app's own Node version, when it asks for one that nvm has. */
const nodePath = root => {
  const wanted = firstMatch(join(root, '.nvmrc'), /v?(\d+)/);
  const versions = join(homedir(), '.nvm/versions/node');
  if (!wanted || !existsSync(versions)) return '';
  const newest = readdirSync(versions)
    .filter(v => v.startsWith(`v${wanted}.`))
    .sort((a, b) => a.localeCompare(b, undefined, {numeric: true}))
    .at(-1);
  return newest ? `${join(versions, newest, 'bin')}:` : '';
};

const STUDIO_JAVA = '/Applications/Android Studio.app/Contents/jbr/Contents/Home';

export const envFor = root => {
  const {CI: _, JAVA_HOME: java, ...env} = process.env;
  // Android Studio moved its Java in an update, which leaves many shells pointing at a missing folder.
  const JAVA_HOME = [java, STUDIO_JAVA].find(dir => dir && existsSync(join(dir, 'bin/java')));
  return {
    ...env,
    ...(JAVA_HOME && {JAVA_HOME}),
    ANDROID_HOME: SDK,
    LANG: 'en_US.UTF-8',
    PATH: `${nodePath(root)}${env.PATH}`,
    RCT_NO_LAUNCH_PACKAGER: '1',
    // Debug builds have no crash reports to match up, and uploading would need a login.
    SENTRY_DISABLE_AUTO_UPLOAD: 'true',
  };
};

/** The same folder in the repo's main checkout, which a worktree shares its history with. */
export const mainCopy = async dir => {
  try {
    const out = await run('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']);
    const [top, common] = out.trim().split('\n');
    return join(dirname(common), relative(top, realpathSync(dir)));
  } catch {
    return null;
  }
};

/** Everything Simdeck needs to know about an app, read from the app itself. */
export const identify = async root => {
  const pkg = packageOf(root);
  const deps = {...pkg.dependencies, ...pkg.devDependencies};
  const expo = deps.expo
    ? JSON.parse(await run(bin(root, 'expo'), ['config', '--json'], {cwd: root, env: envFor(root), timeout: 60_000}))
    : null;
  const native = nativeIds(root);
  // A worktree made before the settings were committed uses the main checkout's.
  const settings = pkg.simdeck ?? packageOf((await mainCopy(root)) ?? root)?.simdeck ?? {};
  const start = settings.start ?? (/\b(expo|react-native) start\b/.test(pkg.scripts?.start) ? 'start' : null);
  return {
    root,
    name: expo?.name ?? firstMatch(join(root, 'app.json'), /"displayName":\s*"([^"]+)"/) ?? basename(root),
    ids: {ios: expo?.ios?.bundleIdentifier ?? native.ios, android: expo?.android?.package ?? native.android},
    expo: Boolean(expo),
    // Expo's development client opens a launcher menu unless it is told which server to load.
    devClientScheme: deps['expo-dev-client'] && expo ? `exp+${expo.slug}` : null,
    startCommand: start ? ['npm', 'run', start, '--'] : [bin(root, deps.expo ? 'expo' : 'react-native'), 'start'],
    cli: name => bin(root, name),
    services: settings.services,
  };
};

/** Ports on this Mac the app expects at "localhost", so an Android device can be given the same ones. */
export const localPorts = root => {
  const ports = new Set();
  for (const name of ['.env', '.env.local', '.env.development', '.env.development.local']) {
    const file = join(root, name);
    if (!existsSync(file)) continue;
    for (const [, port] of readFileSync(file, 'utf8').matchAll(/(?:localhost|127\.0\.0\.1):(\d+)/g)) ports.add(Number(port));
  }
  return [...ports];
};
