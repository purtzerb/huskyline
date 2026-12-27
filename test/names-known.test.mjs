import './setup.mjs';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {inLuau, missingNames} from '../src/names-known.mjs';
import {ROOT} from '../src/util.mjs';

const here = await missingNames(ROOT);

test('nothing in the code uses a name that is made nowhere, or imports what it does not use', t => {
  assert.deepEqual(here.problems, []);
  if (here.notChecked) t.diagnostic(here.notChecked);
});

test('a forgotten import, an unused one and a file that cannot be read are named with their line', {skip: here.notChecked}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'huskyline-names-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'omp'));
  writeFileSync(join(dir, 'src/a.mjs'), "import {join} from 'node:path';\nimport words from './w.json' with {type: 'json'};\n\nexport const open = () => `${BASE_URL}${words}`;\n");
  writeFileSync(join(dir, 'src/b.mjs'), 'const a = 1;\n<<<<<<< one\n');
  writeFileSync(join(dir, 'omp/c.ts'), "import type { X } from 'x';\n\nexport default function (pi: X): void {\n\tpi.on(gone as string);\n}\n");
  const {problems} = await missingNames(dir);
  assert.deepEqual(problems.slice(0, 3), ['omp/c.ts:4: gone is not defined', 'src/a.mjs:1: join is imported and never used', 'src/a.mjs:4: BASE_URL is not defined']);
  assert.match(problems[3], /^src\/b\.mjs:2: Parsing error/);
});

test('in Luau a name counts from where it is made; types, fields, texts and comments are none', () => {
  const found = inLuau(`local a = tern.x
local function f(b: string, c: { d: number }?): { { label: string, at: number } }
\treturn \`x {a.y} {gone(b)} {if c then "{q}" else "n"}\`
end
for _, k in f() do print(k, l2) end
local z = z
obj:go(1)
later()
local function later() end
--[[ nothing ]] local t = { u = 1, [w] = 2 } -- here
type T = { a: number }
return function(m: T) return m.n :: T end`);
  assert.deepEqual(found.map(p => `${p.line} ${p.text.split(' ')[0]}`), ['3 gone', '5 l2', '6 z', '7 obj', '8 later', '10 w']);
});
