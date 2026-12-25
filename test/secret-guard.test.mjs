import './setup.mjs';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test, {after, before} from 'node:test';
import {secretShown, secretToolCall} from '../src/secret-guard.mjs';

// Made up for this test
const PASSWORD = 'Zebra9quartzLamp4';
const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'secret-guard-')));
let program;
before(async () => {
  Object.assign(process.env, {GUARDTEST_TOKEN: PASSWORD, MYSQL_PWD: PASSWORD, GUARDTEST_PAY: `sk_live_${PASSWORD}`});
  const put = (name, text) => {
    mkdirSync(join(cwd, name, '..'), {recursive: true});
    writeFileSync(join(cwd, name), text);
  };
  put('.env', `ERRORWATCH_PUSH_KEY=${PASSWORD}\nMODE=production\n`);
  put('.env.example', 'ERRORWATCH_PUSH_KEY=\n');
  put('app/errors.py', 'import errorwatch\n');
  put('config/deploy.production.yml', `image: app\naccessories:\n  db-replica:\n    cmd: replicate\n    PGPASSWORD: ${PASSWORD}\n`);
  put('config/deploy.staging.yml', 'image: app\nservers: 3\n');
  put('certs/public.pem', '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----\n');
  put('ACME_INFRASTRUCTURE_OVERVIEW.md', `# Servers\nlogin app / ${PASSWORD}\n`);
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {env: {...process.env, GIT_CONFIG_GLOBAL: '/dev/null'}});
  git('init', '-q', '-b', 'main');
  git('add', '-Af');
  git('commit', '-qm', 'all');
  program = spawn(process.execPath, ['-e', 'console.log(1);setInterval(()=>{},1e6)', 'guardtest-db', `mongodb://app:${PASSWORD}@db.example.com`], {stdio: ['ignore', 'pipe', 'ignore']});
  await once(program.stdout, 'data');
});
after(() => {
  program.kill();
  rmSync(cwd, {recursive: true});
});

const stops = async commands => {
  for (const command of commands) {
    const reason = await secretShown(command, {cwd});
    assert.ok(reason, `went through: ${command}`);
    assert.ok(!reason.includes(PASSWORD));
  }
};
const lets = async commands => {
  for (const command of commands) assert.equal(await secretShown(command, {cwd}), null, command);
};

test('stops what printed real passwords on Dec 23', async () => {
  await stops([
    'date; pgrep -fl "guardtest" | cut -c1-400',
    'git grep -niI "errorwatch"; cat app/errors.py',
    `G() { echo "## $1"; git show main:$1; }; for f in production staging; do G config/deploy.$f.yml | sed -E 's/(TOKEN)([A-Z_]*): .*/[hidden]/'; done`,
    `sed -n '1,9p' ACME_INFRASTRUCTURE_OVERVIEW.md | sed -E 's#(PASSWORD[=:] *).*#x#' | cut -c1-120`,
  ]);
});

test('stops the other ways to print them', async () => {
  await stops([
    // What tells the owner's own taps apart
    'cat ~/.local/state/huskyline/needs-page-key',
    'ps aux', 'ps -axo pid,command | grep guardtest | grep -v grep', 'pgrep -f guardtest | xargs ps -o command -p',
    'cat .env', 'head -3 < .env', 'E=.env; grep KEY $E', 'bash -c "cat .env"', 'echo "$(cat .env)"', 'cat <<X\nhi\nX\ncat .env', 'git show HEAD:.env', 'cat .env*',
    `ssh box 'cd app && cat .env'`, 'ssh box "ps aux | head"', 'docker exec web cat /app/.env',
    'grep -rn ERRORWATCH .', 'grep -rni errorwatch --include=".*" .', 'rg --hidden -i errorwatch', 'cat config/deploy.production.yml', 'cat config/*.yml', 'if true; then cat .env; fi | head',
    'env', 'env | grep GUARDTEST', 'printenv GUARDTEST_TOKEN', 'docker exec web env', 'ssh box env', '. ./.env && echo "$ERRORWATCH_PUSH_KEY"', 'docker compose config', 'docker inspect web', 'docker inspect web | grep PASSWORD', "docker inspect web | jq '.[0]'", 'docker compose config | grep -A20 image', 'docker inspect web | grep -A30 Mounts', 'docker inspect web | rg -C 40 Name', 'docker inspect web | grep -i postgres',
    'docker compose config | jq .services.db', "docker inspect web | jq '.[0] | .State, .'", 'env | grep MYSQL_PWD', 'printenv GUARDTEST_PAY',
    'git show', 'git log -p -1', 'git show HEAD -- config', 'find . -name ".env*" -exec cat {} \\;', 'find . -name ".env*" | xargs cat', 'cat .envrc', 'diff .env .env.example',
  ]);
});

test('lets work go on that shows no secret', async () => {
  await lets([
    'ps -axo pid,etime,comm', 'pgrep -f guardtest', 'ps aux | wc -l', 'kill $(pgrep -f guardtest-nothing)', 'ps -axo pid,command | grep no-such-program', `ps -axo pid,command | awk '{print $1}'`,
    'ps -axo pid,command | node /x/masked.mjs | grep guardtest', 'pgrep -fl guardtest | cut -c1-10',
    `grep -oE '^[A-Z0-9_]+=' .env`, 'grep -c . .env', 'cut -d= -f1 .env', `sed 's/=.*/=…/' .env`, 'set -a; . ./.env; set +a; npm test', 'node --env-file=.env x.mjs', 'cp .env copy/.env', 'ls -la .env*', `sed -i '' '/^X/d' .env`, 'cat .env > /dev/null', 'cat .env.example',
    `git grep -ni errorwatch -- . ':!*.env*'`, 'git grep -lni errorwatch', 'git grep -n import', 'rg -i errorwatch', 'grep -rn import .',
    'cat config/deploy.staging.yml', 'grep image config/deploy.production.yml', 'cat config/deploy.production.yml | grep -v PASSWORD',
    `git commit -m 'cat .env; ps aux'`, `cat > x.sh <<'E'\nps aux\ncat .env\nE\nchmod +x x.sh`, 'echo "never cat .env"', 'cat app/errors.py # not .env',
    'env NODE_ENV=test npm test', 'env | cut -d= -f1', 'env | grep NO_SUCH_NAME', '. ./.env; echo done', 'docker compose config --services', "docker inspect -f '{{.State.Status}}' web", 'cat certs/public.pem',
    'git show --stat', "git show HEAD -- app", 'git log --oneline', "git diff HEAD", 'find . -name "*.py" -exec cat {} \\;', 'find . -name ".env*"', 'find . -name "*.py" | xargs cat',
    "rg -l import -g '!*.env*' | xargs head -5", "git grep -l import -- . ':!*.env*' | xargs sed -n 1p", "find . -type f -not -name '.env*' | xargs cat", "find . ! -name '.env' -exec cat {} +",
    "docker inspect web | jq '.[0].State'", 'docker inspect web | grep IPAddress', 'env | grep ^PATH=',
  ]);
});

test('trying a command out changes nothing and never takes long', async () => {
  const files = () => readdirSync(cwd).sort();
  const had = files();
  for (const command of [
    "ps aux | sed 's/a/b/gw out'", `ps aux | sed 's/a/b/w${cwd}/out'`, "ps aux | sed -n '1w out'", 'ps aux | uniq - out', 'ps aux | sort --outp=out', 'ps aux | sort -ro out', 'ps aux | sort -k1 -o out',
    `ps aux | awk '{print "}" > "out"}'`, `ps aux | awk '{printf "x" >> "out"}'`, 'uniq config/deploy.production.yml out', "sed 's/a/b/;w out' config/deploy.production.yml", 'git grep -nOtouch image', 'git diff --output=out HEAD~0',
  ]) await secretShown(command, {cwd});
  assert.deepEqual(files(), had);

  const began = Date.now();
  await secretShown(`echo ${'{a,b}'.repeat(24)}`, {cwd});
  await secretShown(`x=aaaaaaaa; ${'x=$x$x; '.repeat(60)} cat $x`, {cwd});
  assert.ok(Date.now() - began < 2000);
});

test('covers the tools that read files, and commands inside code', async () => {
  const call = (tool, input) => secretToolCall(tool, input, {cwd});
  for (const [tool, input] of [
    ['read', {path: '.env'}], ['read', {path: `${cwd}/.env:1-3`}], ['read', {path: 'config/deploy.production.yml:raw'}], ['grep', {pattern: 'ERRORWATCH', path: '.'}],
    ['eval', {language: 'py', code: 'print(sh("cat .env"))'}], ['eval', {language: 'py', code: "print(open('.env').read())"}],
  ]) assert.ok(await call(tool, input), JSON.stringify(input));
  for (const [tool, input] of [
    ['read', {path: 'app/errors.py'}], ['read', {path: 'config/deploy.staging.yml'}], ['read', {path: 'https://example.com/.env'}], ['grep', {pattern: 'import', path: 'app'}], ['grep', {pattern: 'ERRORWATCH', path: '.;!.env'}],
    ['eval', {language: 'js', code: 'await sh`npm test`'}], ['write', {path: '.env', content: 'A=1'}],
  ]) assert.equal(await call(tool, input), null, JSON.stringify(input));
});
