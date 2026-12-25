
/**
 * Reads a shell command far enough to know which programs it starts, with which words, and where their output goes.
 * It never runs anything. What only the shell can know, such as a variable set elsewhere, is ANY.
 *
 * A list is an array of pipelines, a pipeline an array of stages. A stage is `{words, reads, writes, body}` for a program,
 * or also has `here` (the word behind `<<<`) or `group` (a list, for `( )`, `{ }`, loops and conditions). A word is an array of parts: `{text, quoted}`,
 * `{name}` for a variable or `{list}` for `$( )`.
 */
export const ANY = '\0';

const CLOSES = {'(': ')', '{': '}', if: 'fi', for: 'done', while: 'done', until: 'done', select: 'done', case: 'esac'};
const SKIPPED = new Set(['do', 'then', 'else', 'elif', '!', 'time']);
const literal = word => (word?.length === 1 && !word[0].quoted ? word[0].text : undefined);

export const parse = source => {
  let i = 0;
  const bodies = [];

  const substitution = () => {
    // At the `(` of `$(`
    i++;
    const list = readList(')');
    return {list};
  };
  const dollar = () => {
    // At the `$`
    if (source[i + 1] === '(' && source[i + 2] === '(') {
      const end = source.indexOf('))', i);
      i = end < 0 ? source.length : end + 2;
      return {name: '?'};
    }
    if (source[i + 1] === '(') {
      i++;
      return substitution();
    }
    const [all, plain, braced] = /^\$(?:(\w+|[@*#?$!-])|\{([^}]*)\})/.exec(source.slice(i, i + 300)) ?? ['$'];
    i += all.length;
    if (all === '$') return {text: '$'};
    return {name: plain ?? (/^\w+$/.test(braced) ? braced : '?')};
  };
  const backticks = () => {
    const end = source.indexOf('`', i + 1);
    const inner = source.slice(i + 1, end < 0 ? undefined : end);
    i = end < 0 ? source.length : end + 1;
    return {list: parse(inner)};
  };

  const readWord = () => {
    const word = [];
    const add = (text, quoted) => {
      const last = word.at(-1);
      if (last && last.text !== undefined && last.quoted === quoted) last.text += text;
      else word.push({text, quoted});
    };
    while (i < source.length) {
      const c = source[i];
      if (/[\s;&|()<>]/.test(c)) break;
      if (c === '\\') {
        if (source[i + 1] !== '\n') add(source[i + 1] ?? '', true);
        i += 2;
      } else if (c === "'") {
        const end = source.indexOf("'", i + 1);
        add(source.slice(i + 1, end < 0 ? undefined : end), true);
        i = end < 0 ? source.length : end + 1;
      } else if (c === '"') {
        i++;
        add('', true);
        while (i < source.length && source[i] !== '"') {
          if (source[i] === '\\') {
            add(/["\\$`]/.test(source[i + 1] ?? '') ? source[i + 1] : source.slice(i, i + 2), true);
            i += 2;
          } else if (source[i] === '$') word.push(dollar());
          else if (source[i] === '`') word.push(backticks());
          else add(source[i++], true);
        }
        i++;
      } else if (c === '$' && source[i + 1] === "'") i++;
      else if (c === '$') word.push(dollar());
      else if (c === '`') word.push(backticks());
      else {
        add(c, false);
        i++;
      }
    }
    return word;
  };

  const blanks = () => {
    for (;;) {
      if (source[i] === '\\' && source[i + 1] === '\n') i += 2;
      else if (source[i] === ' ' || source[i] === '\t' || source[i] === '\r') i++;
      else return;
    }
  };

  /** The text of `<<EOF` starts on the next line, whatever else is still on this one. */
  const takeBodies = () => {
    for (const {stage, end, tabs} of bodies.splice(0)) {
      const lines = [];
      while (i < source.length) {
        const stop = source.indexOf('\n', i);
        const line = source.slice(i, stop < 0 ? undefined : stop);
        i = stop < 0 ? source.length : stop + 1;
        if ((tabs ? line.trimStart() : line) === end) break;
        lines.push(line);
      }
      stage.body = lines.join('\n');
    }
  };

  const readStage = closer => {
    const stage = {words: [], reads: [], writes: []};
    for (;;) {
      blanks();
      const c = source[i];
      if (c === undefined || /[;\n|]/.test(c) || c === ')' || (c === '&' && source[i + 1] !== '>')) return stage;
      if (c === '#') {
        while (i < source.length && source[i] !== '\n') i++;
        return stage;
      }
      const redirect = /^(\d?|&)(<<<|<<-?|<\(|>\(|<|>>|>\||>)(&?)/.exec(source.slice(i, i + 6));
      if (redirect) {
        const [all, from, sign, copy] = redirect;
        i += all.length;
        if (sign.endsWith('(')) {
          stage.words.push([{list: readList(')')}]);
          continue;
        }
        blanks();
        const target = readWord();
        if (sign.startsWith('<<') && sign !== '<<<') bodies.push({stage, end: target.map(p => p.text ?? '').join(''), tabs: sign === '<<-'});
        else if (sign === '<') stage.reads.push(target);
        else if (sign === '<<<') stage.here = target;
        else if (sign.startsWith('>') && from !== '2') stage.writes.push(copy ? null : target);
        continue;
      }
      if (c === '(') {
        // `name()` starts a function, `(` a group
        if (stage.words.length === 1 && source[i + 1] === ')') {
          i += 2;
          stage.defines = literal(stage.words.pop());
          while (/\s/.test(source[i] ?? '')) i++;
          continue;
        }
        i++;
        if (stage.words.length) {
          // An array: `P=(a b)`
          while (i < source.length && source[i] !== ')') i++;
          i++;
          continue;
        }
        stage.group = readList(')');
        continue;
      }
      const word = readWord();
      if (!word.length) {
        i++;
        continue;
      }
      const name = stage.words.length || stage.group ? undefined : literal(word);
      if (name !== undefined && SKIPPED.has(name)) continue;
      if (name !== undefined && Object.hasOwn(CLOSES, name)) {
        if (name === 'for' || name === 'select') {
          const each = readStage();
          const [variable, , ...values] = each.words;
          stage.each = {name: literal(variable), values};
        } else if (name === 'case') readWordsUntil('in');
        stage.group = readList(CLOSES[name]);
        continue;
      }
      if (name !== undefined && name === closer) {
        stage.closed = true;
        return stage;
      }
      stage.words.push(word);
    }
  };
  const readWordsUntil = end => {
    for (;;) {
      blanks();
      if (i >= source.length || source[i] === '\n') return;
      const word = readWord();
      if (!word.length) i++;
      else if (literal(word) === end) return;
    }
  };

  function readList(closer) {
    const list = [];
    let pipeline = [];
    const end = () => {
      if (pipeline.length) list.push(pipeline);
      pipeline = [];
    };
    while (i < source.length) {
      const stage = readStage(closer);
      if (stage.words.length || stage.group || stage.reads.length) pipeline.push(stage);
      if (stage.closed) break;
      const c = source[i];
      if (c === undefined) break;
      i++;
      if (c === ')') {
        if (closer === ')') break;
        end();
      } else if (c === '|' && source[i] !== '|') {
        if (source[i] === '&') i++;
      } else {
        const twice = source[i] === c;
        if (twice) i++;
        if (c === '&' && !twice) pipeline.background = true;
        end();
      }
      if (c === '\n') takeBodies();
    }
    end();
    return list;
  }
  return readList();
};
