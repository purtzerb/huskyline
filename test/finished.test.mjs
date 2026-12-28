import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {clearFinished, createNames, lentJobs} from '../src/finished.mjs';

const HOUR = 3_600_000;
const line = (hoursAgo, role, text) => `${JSON.stringify({type: 'message', timestamp: new Date(Date.now() - hoursAgo * HOUR).toISOString(), message: {role, content: text}})}\n`;

/** An agents' folder with jobs in it, and the conversations that name them. An hour old, all of it. */
const world = t => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'finished-')));
  t.after(() => rmSync(top, {recursive: true, force: true}));
  const root = join(top, 'agents-work');
  mkdirSync(root);
  const old = new Date(Date.now() - HOUR);
  const put = (...paths) => {
    for (const path of paths) {
      mkdirSync(dirname(join(root, path)), {recursive: true});
      writeFileSync(join(root, path), 'x');
    }
  };
  const has = path => existsSync(join(root, path));
  const talk = (name, ...said) => {
    writeFileSync(join(top, name), said.join(''));
    return join(top, name);
  };
  /** `job` with packages in `at`, as `npm ci` leaves it. */
  const packages = (job, at = '') => put(...['package.json', 'yarn.lock', 'node_modules/a/index.js'].map(f => join(job, at, f)));
  const who = {live: [], leads: [], ended: [{file: talk('ended', line(3, 'assistant', 'I work in agents-work/done and agents-work/{lender,busy}.')), at: Date.now() - 2 * HOUR}], folders: []};
  // Files just made count as work, so the clock of the test stands an hour later for them: they are dated back.
  const age = () => execFileSync('/usr/bin/find', [root, '-exec', '/usr/bin/touch', '-h', '-t', `${old.getFullYear()}${[old.getMonth() + 1, old.getDate(), old.getHours(), old.getMinutes()].map(n => String(n).padStart(2, '0')).join('')}`, '{}', '+']);
  const clear = async more => {
    age();
    const now = Date.now;
    // A changed date cannot be set back, so for the look at it time goes on by an hour.
    Date.now = () => now() + HOUR;
    try {
      return (await clearFinished({who: async () => who, roots: [root], open: async () => 'n/elsewhere\n', free: async () => 100, ...more})).map(p => p.slice(root.length + 1)).sort();
    } finally {
      Date.now = now;
    }
  };
  return {top, root, put, has, talk, packages, who, clear};
};

test('only what a tool makes again exactly goes; apps, results and whatever else lies in a build folder stay', async t => {
  const {root, put, has, packages, clear} = world(t);
  packages('done');
  put('done/ios/Podfile.lock', 'done/.gitignore');
  const goes = ['node_modules', '.next', 'ios/Pods', 'android/app/build/intermediates', 'android/app/build/generated', 'android/app/.cxx', 'ios/build/dd/ModuleCache.noindex', 'ios/build/dd/Build/Intermediates.noindex'];
  put(...goes.map(f => `done/${f}/x`), 'done/ios/Pods/Lib.xcframework/dSYMs/Lib.dSYM/x', 'done/node_modules/dotenv/.env');
  const stays = ['ios/build/Logs/Test/run.xcresult', 'ios/build/dd/Build/Products/App.app/App', 'android/app/build/outputs/apk/release/app-release.apk', 'android/app/build/outputs/mapping/release/mapping.txt', 'android/build/reports/tests.html', 'dist/report.md', 'build/results.sqlite', 'coverage', 'target/debug/x', 'tmp/jest_dx/x', 'app/Pods/x', 'loose/node_modules/x', 'unlocked/package.json'];
  put(...stays.map(f => `done/${f}`));
  put('done/ios/build/dd2/Build/Intermediates.noindex/ArchiveIntermediates/App.app.dSYM/x');
  // An app of a whole build can lie among what is made on the way to it.
  put('done/lib/android/build/intermediates/apk/release/app.apk');
  assert.deepEqual(await clear(), goes.map(f => `done/${f}`).sort());
  assert.deepEqual([...stays, 'lib/android/build/intermediates/apk/release/app.apk'].filter(f => !has(`done/${f}`)), []);
  assert.ok(existsSync(root));
});

test('a file git does not know and does not ignore stays with its folder', async t => {
  const {root, put, has, clear} = world(t);
  put('done/android/lib/build/generated/hand.kt');
  execFileSync('git', ['init', '-q', join(root, 'done')]);
  assert.deepEqual(await clear(), []);
  writeFileSync(join(root, 'done/.gitignore'), 'build/\n');
  assert.deepEqual(await clear(), ['done/android/lib/build/generated']);
  assert.ok(!has('done/android/lib/build/generated'));
});

test('a lock file further up counts only for a package of its workspace', async t => {
  const {root, put, clear} = world(t);
  put('done/package.json', 'done/tools/x/package.json', 'done/tools/x/node_modules/a', 'done/apps/web/package.json', 'done/apps/web/node_modules/a', 'done/sharp/package.json', 'done/sharp/node_modules/a');
  writeFileSync(join(root, 'done/package-lock.json'), JSON.stringify({packages: {'': {dependencies: {sharp: '1'}}, 'apps/web': {name: 'web'}}}, null, 2));
  assert.deepEqual(await clear(), ['done/apps/web/node_modules']);
});

test('a lock file that cannot be read, or that only knows a dependency of that name, keeps its job and not the others', async t => {
  const {root, put, packages, clear} = world(t);
  packages('lender');
  const job = path => put(`done/${path}/package.json`, `done/${path}/node_modules/a`);
  ['one', 'two', 'npm/x', 'bun/@me/lib', 'bun/apps/web', 'bun/packages', 'pnpm/@me/lib', 'pnpm/web'].forEach(job);
  const lock = (path, text) => writeFileSync(join(root, 'done', path), text);
  lock('one/package-lock.json', '{"packages": {"": {}');
  lock('two/yarn.lock', '<<<<<<< HEAD\na@1:\n=======\n>>>>>>> main\n');
  lock('npm/package-lock.json', '{"packages": {"x": {}');
  lock('bun/bun.lock', '{\n  "workspaces": {\n    "": {\n      "dependencies": {\n        "@me/lib": "1",\n      },\n    },\n    "apps/web": {\n      "name": "web",\n    },\n  },\n  "packages": {\n    "@me/lib": ["@me/lib@1.0.0", "", {}, "sha"],\n  }\n}\n');
  lock('pnpm/pnpm-lock.yaml', "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      '@me/lib':\n        specifier: ^1\n\n  web:\n    dependencies: {}\n\npatchedDependencies:\n  '@me/lib':\n    hash: x\n");
  assert.deepEqual(await clear(), ['done/bun/apps/web/node_modules', 'done/pnpm/web/node_modules', 'lender/node_modules']);
});

test('packages without a lock file, in git or with a repo of their own stay', async t => {
  const {root, put, packages, clear} = world(t);
  put('done/a/package.json', 'done/a/node_modules/x');
  packages('done', 'b');
  put('done/b/node_modules/@me/lib/.git/HEAD');
  packages('lender');
  execFileSync('git', ['init', '-q', join(root, 'lender')]);
  execFileSync('git', ['-C', join(root, 'lender'), 'add', '-f', '.']);
  assert.deepEqual(await clear(), []);
});

test('finished is said, not guessed: without an agent\'s recorded end, or with anybody who names or sits in the job, all stays', async t => {
  const {top, root, talk, packages, who, clear} = world(t);
  packages('done');
  packages('nobodys');
  const all = {...who};
  const reset = () => Object.assign(who, {live: [], leads: [], folders: [], ...{ended: all.ended}});
  const stays = async (more, why) => {
    reset();
    Object.assign(who, more);
    assert.deepEqual(await clear(), [], why);
  };
  await stays({ended: []}, 'nobody recorded an end');
  await stays({ended: [{...all.ended[0], at: Date.now() + HOUR}]}, 'it ended just now');
  const listed = talk('listed', line(3, 'assistant', 'I work in agents-work/done.'), line(3, 'toolResult', '4 agents-work/nobodys'));
  Object.assign(who, {ended: [{file: listed, at: Date.now() - 2 * HOUR}], leads: [talk('lead', line(1, 'user', 'I am trying out agents-work/done myself, leave it'))]});
  assert.deepEqual(await clear(), [], 'the owner told the lead that it is in use, and the other job was only in a listing');
  for (const said of ['ls agents-work/do*/src', 'cd "$HOME/agents-work"/done', 'cd ~/agents-work && cd done', 'cd ~/agents-work\ncd "done"', 'agents-work/d{one,two}/x', 'agents-work/do{m..p}e/x', 'Is it in agents-work/done? Leave it.', 'It is agents-work/done- I think', 'agents-work.main/done/x']) await stays({live: [talk('open', line(9, 'assistant', said))]}, said);
  await stays({leads: [talk('lead', line(1, 'user', 'Can you leave agents-work/done?'))]}, 'a question of the owner');
  await stays({folders: [join(root, 'done/app')]}, 'a chat sits in it');
  const open = talk('open', line(9, 'user', `see ${root}/done, please`));
  await stays({live: [open]}, 'an open chat named it nine hours ago');
  appendFileSync(open, line(0, 'user', 'go on'));
  await stays({live: [open]}, 'and it still counts once that chat goes on');
  await stays({leads: [talk('lead', line(1, 'assistant', 'I look into agents-work/done myself'))]}, 'the lead took it up after the end');
  writeFileSync(join(root, '.keep'), 'done\n');
  await stays({}, 'it is to be kept');
  writeFileSync(join(root, '.keep'), '');
  reset();
  who.leads = [talk('lead', line(5, 'assistant', 'Agent, work in agents-work/done'), line(1, 'toolResult', 'It is done in agents-work/done'))];
  assert.deepEqual(await clear(), ['done/node_modules'], 'the order and the report of its own agent do not hold it');
  assert.ok(existsSync(top));
});

test('a link from anywhere else keeps a job whole, however deep it lies and also from within packages', async t => {
  const {top, root, packages, put, clear} = world(t);
  packages('lender', 'app');
  mkdirSync(join(top, 'code'));
  const links = [
    ['agents-work/busy/app/packages/group/pkg/sub/node_modules', join(root, 'lender/app/node_modules')],
    ['agents-work/busy/node_modules/a', '../../lender/app/node_modules/a'],
    ['agents-work/busy/node_modules/@me/lib', join(root, 'lender/app')],
    ['code/deep/node_modules', join(root, 'lender/app/node_modules')],
  ];
  for (const [from, to] of links) {
    mkdirSync(dirname(join(top, from)), {recursive: true});
    symlinkSync(to, join(top, from));
    assert.deepEqual(await clear({places: async () => [join(top, 'code')]}), [], from);
    unlinkSync(join(top, from));
  }
  put('lender/tools/x');
  symlinkSync('../app/node_modules', join(root, 'lender/tools/node_modules'));
  assert.deepEqual(await clear(), ['lender/app/node_modules'], 'its own links do not count');
});

test('a folder that cannot be searched for links stops the round', async t => {
  const {top, root, packages, has, clear} = world(t);
  packages('done');
  const shut = join(top, 'shut');
  mkdirSync(shut);
  chmodSync(shut, 0);
  await assert.rejects(clear({places: async () => [shut]}), /Cannot tell who borrows/).finally(() => chmodSync(shut, 0o700));
  assert.ok(has('done/node_modules'));
  assert.deepEqual(await lentJobs([root], [root]), new Set());
});

test('before each single folder it is asked again who works, what is open and what changed', async t => {
  const {root, packages, put, has, who, clear} = world(t);
  const both = () => [has('done/a/node_modules'), has('done/b/node_modules')];
  const again = () => (packages('done', 'a'), packages('done', 'b'));
  const gone = () => !both().every(Boolean);
  again();
  assert.equal((await clear({open: async () => (gone() ? `n${join(root, 'done/b/x')}\n` : 'n/elsewhere\n')})).length, 1, 'opened meanwhile');
  again();
  assert.equal((await clear({who: async () => (gone() ? {...who, folders: [join(root, 'done')]} : who)})).length, 1, 'taken up meanwhile');
  again();
  assert.equal((await clear({who: async () => (gone() ? null : who)})).length, 1, 'nobody can say any more');
  again();
  const later = new Date(Date.now() + 2 * HOUR);
  const remove = async path => {
    rmSync(path, {recursive: true});
    put('done/new.js');
    utimesSync(join(root, 'done/new.js'), later, later);
  };
  assert.equal((await clear({remove})).length, 1, 'worked in meanwhile');
  rmSync(join(root, 'done/new.js'));
  again();
  const now = new Date(Date.now() + HOUR);
  assert.deepEqual(await clear({places: async () => (utimesSync(join(root, 'done/a/node_modules/a'), now, now), [])}), [], 'installed just now');
  assert.deepEqual(await clear({open: async () => null}), [], 'it cannot be told what is open');
  assert.deepEqual(await clear({free: async () => 12}), [], 'the disk is tight');
  assert.ok(both().every(Boolean));
});

test('a conversation that cannot be read stops the round, and one is read on from where it was', async t => {
  const {top, root, talk, packages, has, who, clear} = world(t);
  packages('done');
  who.live = [join(top, 'none.jsonl')];
  await assert.rejects(clear(), /ENOENT/);
  assert.ok(has('done/node_modules'));
  const names = createNames([root]);
  const file = talk('long', line(1, 'user', 'agents-work/a.'));
  assert.deepEqual([...(await names(file)).keys()], ['agents-work/a.', 'agents-work/a']);
  appendFileSync(file, line(0, 'assistant', 'cd /x/agents-work.main/b/src && ls'));
  assert.deepEqual([...(await names(file)).keys()].slice(2), ['agents-work/b']);
});
