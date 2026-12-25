import './setup.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {followChecks, loadLeft, waitsBeside} from '../src/reminders.mjs';

const call = (name, id) => ({type: 'toolCall', name, id});

test('a wait beside a command is found wherever it stands', () => {
  assert.deepEqual(waitsBeside([call('bash', 'a'), call('wait', 'b')]), ['b']);
  assert.deepEqual(waitsBeside([call('wait', 'a'), {type: 'text', text: 'x'}, call('bash', 'b')]), ['a']);
  assert.deepEqual(waitsBeside([call('wait', 'a')]), []);
  assert.deepEqual(waitsBeside([call('read', 'a'), call('wait', 'b')]), []);
});

test('claiming a pass is answered only when code changed and nothing was run since', () => {
  const chat = followChecks();
  const edit = {input: '@@:open src/a.ts\n@@:find\nx\n@@:rep\ny'};
  assert.equal(chat.answer('All 12 tests pass.'), null, 'changed nothing itself');
  chat.done('edit', edit, false);
  assert.equal(chat.answer('Once the tests pass I will commit.'), null);
  assert.equal(chat.answer('The reviewer says the tests pass.'), null);
  assert.match(chat.answer('Fixed. All 12 tests pass.'), /has not run any test/);
  assert.equal(chat.answer('Fixed. All 12 tests pass.'), null, 'said once');

  chat.done('bash', {command: 'cd api && npx jest src/a.test.ts'}, true);
  assert.equal(chat.answer('All 12 tests pass.'), null);
  chat.done('bash', {command: "perl -0pi -e 's/a/b/' src/b.ts"}, false);
  assert.match(chat.answer('Lint and types are clean, tests passed.'), /b\.ts was changed after/);
  chat.done('bash', {command: 'cat > src/c.ts <<E\nx\nE\nnpm run check'}, false);
  chat.done('write', {path: 'notes.md', content: ''}, false);
  assert.equal(chat.answer('All 12 tests pass.'), null, 'a document needs no test');
});

test('load in the background needs an end of its own', () => {
  // From the command that left 48 processes running on Dec 23
  assert.ok(loadLeft(`P=; for i in $(seq 24); do ( exec node -e 'for(;;);' ) & P="$P $!"; done; npx jest; kill $P`));
  assert.ok(loadLeft('yes > /dev/null & sleep 5; kill $!'));
  assert.ok(loadLeft('stress --cpu 8 &'));
  for (const command of [
    `for i in $(seq 24); do timeout 120 node -e 'for(;;);' & done; npx jest`, 'yes | head -5 &', 'stress --cpu 8 --timeout 60 &', 'npm run dev &', `node -e 'for(;;);'`,
    'curl -s localhost & wait', 'grep -n "yes &" a.txt', `cat > a.sh <<'E'\nyes &\nE`,
  ]) assert.equal(loadLeft(command), null, command);
});
