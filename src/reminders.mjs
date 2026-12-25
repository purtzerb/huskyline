import {basename} from 'node:path';
import {parse} from './shell.mjs';

/** Mistakes agents have really made, noticed at the moment they make them. No model is asked anything here. */

export const WAIT = 'Not started: `wait` stood beside a command. When the command is over first, that `wait` sleeps on for up to half an hour with nothing to wake it. '
  + 'The command itself runs. Read its answer, and call `wait` by itself only if that says it went to the background.';

/** The `wait` calls of one message that stand beside a command. */
export const waitsBeside = content => {
  const calls = content.filter(part => part.type === 'toolCall');
  return calls.some(c => c.name === 'bash') ? calls.filter(c => c.name === 'wait').map(c => c.id) : [];
};

// --- "All tests pass" ---

const RUNS = /\b(?:node\s+(?:\S+\s+)*--test|(?:npm|pnpm|yarn|bun)\s+(?:\S+\s+)*?(?:run\s+)?(?:-\w+\s+)*(?:test|check|verify|lint|types?|typecheck|gate|build)\b[\w:-]*|jest|vitest|playwright|maestro|pytest|unittest|rspec|(?:rails|rake)\s+test|go\s+(?:test|vet|build)|cargo\s+(?:test|check|clippy|build)|swift\s+(?:test|build)|xcodebuild|tsc|eslint|rubocop|ruff|node\s+--check|omp\s+ttsr\s+test|gate\.sh)\b/;
const CLAIM = /\b(?:tests?|suites?|specs?|checks|lint(?:er)?|type ?check(?:s|ing)?|types|build)\b[^.!?\n|]{0,40}?\b(?:pass(?:es|ed|ing)?|(?:is|are|was|were|all) (?:green|clean)|succeed(?:s|ed)?)\b/i;
/** Plans, conditions, failures and what others said are not a claim of one's own. */
const NO_CLAIM = /\b(?:if|once|when|until|unless|should|must|will|would|can|could|cannot|need(?:s|ed)?|to pass|not|never|n't|no|fail(?:s|ed|ing)?|before|after|whether|expected|says?|said|reports?|reported|reviewer|review|agent|builder|did ?n.t|ci)\b/i;
const CODE = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|swift|kt|java|php|sh|css|scss|sql|luau?|vue|svelte|c|h|cpp|m)$/i;

export const claimsPass = text => text.replace(/```[\s\S]*?```/g, '').split(/(?<=[.!?])\s+|\n/).find(sentence => CLAIM.test(sentence) && !NO_CLAIM.test(sentence))?.trim();
/** Code changed from the shell: `sed -i`, `perl -pi`, a script that writes a file, or `cat > x.ts`. Not in a scratch folder. */
const IN_PLACE = /\b(?:sed\s+(?:-\w+\s+)*-i|perl\s+-\w*p?i)\b[^\n]*?([\w./~-]+\.(?:[cm]?[jt]sx?|py|rb|go|swift|kt|css))\b|>\s*([\w./~-]+\.(?:[cm]?[jt]sx?|py|rb|go|swift|kt|css))\b|open\(\s*(?:p|path|f|["']([^"']+)["'])\s*,\s*["']w["']\)/;
const fromShell = command => {
  const found = IN_PLACE.exec(command);
  const file = found && (found[1] ?? found[2] ?? found[3] ?? 'the code');
  return file && !/^(?:\/private)?\/(?:tmp|var)\//.test(file) ? file : undefined;
};
export const runsChecks = command => RUNS.test(command);
const written = (tool, input) => (tool === 'write' ? [input.path] : tool === 'edit' ? [...String(input.input ?? '').matchAll(/^@@:open (.+)$/gm)].map(m => m[1]) : []).filter(p => typeof p === 'string' && !p.includes('://') && CODE.test(p));

/** Follows one chat: which code it changed, and whether anything was run since. */
export const followChecks = () => {
  let changed = null;
  let ran = false;
  let told = null;
  return {
    done: (tool, input, failed) => {
      const said = tool === 'bash' ? input.command : tool === 'eval' ? input.code : null;
      if (typeof said === 'string' && runsChecks(said)) {
        ran = true;
        changed = null;
      }
      const file = failed ? undefined : written(tool, input).at(-1) ?? (typeof said === 'string' && !runsChecks(said) ? fromShell(said) : undefined);
      if (file) changed = file;
    },
    /** What to say to a last message that claims a pass, or null. */
    answer: text => {
      const claim = changed && claimsPass(text);
      if (!claim || told === changed) return null;
      told = changed;
      return `You wrote “${claim.slice(0, 160)}”, but ${ran ? `${basename(changed)} was changed after the last check you ran` : 'this chat has not run any test or check'}. `
        + 'Run the tests that cover it, on their own so that their exit status is not lost, and correct your report if needed. If you only put back what you had tried out, or somebody else ran them, say so in a few words.';
    },
  };
};

// --- Load that outlives its command ---

const LOAD = 'Not started: this starts load in the background with no end of its own. If the command is cut off by its time limit, the `kill` at its end never runs. '
  + 'On Dec 23, 48 such processes ran on for up to 28 minutes and broke the timing of other tests. Give each one its own limit, `timeout 120 node -e …`, and check at the end that `pgrep -f` finds none.';
const BUSY = /for\s*\(\s*;\s*;\s*\)\s*(?:;|\{\s*\})|while\s*\(\s*(?:1|true)\s*\)\s*(?:;|\{\s*\})|while\s+(?:True|1)\s*:\s*pass\b|\bloop\s*(?:\{\s*\}|do\s*;?\s*end)/;
const plain = word => word.map(p => p.text ?? '').join('');

const endless = stage => {
  if (stage.group) return stage.group.some(p => p.some(endless));
  let words = stage.words.map(plain);
  while (/^(?:exec|nohup|nice|env|command|caffeinate|\w+=.*|-\w*|\d+)$/.test(words[0] ?? '')) words = words.slice(1);
  const name = basename(words[0] ?? '');
  if (name === 'yes') return true;
  if (/^stress(?:-ng)?$/.test(name)) return !words.some(w => /^(?:-t|--timeout)/.test(w));
  return /^(?:node|bun|python3?|perl|ruby)$/.test(name) && words.some(w => BUSY.test(w));
};
const inBackground = list => list.some(pipeline => (pipeline.background && pipeline.every(stage => endless(stage))) || pipeline.some(stage => stage.group && inBackground(stage.group)));

export const loadLeft = command => (/&/.test(command) && inBackground(parse(command)) ? LOAD : null);
