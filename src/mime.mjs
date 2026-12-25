/** The words of an e-mail as it was sent: its headers, and its text without attachments. Nothing in it is ever run or loaded. */

const decode = (bytes, charset) => {
  try {
    return new TextDecoder(charset || 'utf-8').decode(bytes);
  } catch {
    // A charset nobody knows is nearly always plain Western text.
    return bytes.toString('latin1');
  }
};

const quoted = text => Buffer.from(text.replace(/=\r?\n/g, '').replace(/=([\dA-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))), 'latin1');

/** "=?utf-8?Q?Gr=C3=BC=C3=9Fe?=" and the like. Two in a row belong together, also when a letter is cut in half between them. */
export const readWords = text => text.replace(/\?=\s+=\?/g, '?==?').replace(/(?:=\?[^?\s]+\?[bq]\?[^?]*\?=)+/gi, run => {
  const parts = [...run.matchAll(/=\?([^?*\s]+)(?:\*[^?]*)?\?([bq])\?([^?]*)\?=/gi)].map(([, charset, way, body]) => ({
    charset: charset.toLowerCase(), bytes: /b/i.test(way) ? Buffer.from(body, 'base64') : quoted(body.replaceAll('_', ' ')),
  }));
  const runs = [];
  for (const p of parts) if (runs.at(-1)?.charset === p.charset) runs.at(-1).bytes.push(p.bytes); else runs.push({charset: p.charset, bytes: [p.bytes]});
  return runs.map(r => decode(Buffer.concat(r.bytes), r.charset)).join('');
});

/** `raw` is the mail in latin1, so that every byte is still there. */
export const readHeaders = raw => {
  const end = raw.search(/\r?\n\r?\n/);
  const lines = (end < 0 ? raw : raw.slice(0, end)).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
  const all = new Map();
  for (const line of lines) {
    const at = line.indexOf(':');
    const name = line.slice(0, at).toLowerCase();
    // The first of a name counts, as servers put theirs on top.
    if (at > 0 && !all.has(name)) all.set(name, line.slice(at + 1).trim());
  }
  return {
    header: name => {
      const value = all.get(name);
      return value === undefined ? undefined : readWords(/[\x80-\xff]/.test(value) ? decode(Buffer.from(value, 'latin1')) : value);
    },
    body: end < 0 ? '' : raw.slice(end).replace(/^\r?\n\r?\n/, ''),
  };
};

const param = (value, name) => value?.match(new RegExp(`${name}\\*?=(?:"([^"]*)"|([^;\\s]+))`, 'i'))?.slice(1).find(v => v !== undefined);

const MOST_PARTS = 100;
/** Every part that is text and no attachment, as [{type, text}], and the names of what is attached. */
export const readParts = raw => {
  const found = {texts: [], attached: []};
  let seen = 0;
  const walk = (text, depth) => {
    if (depth > 8 || ++seen > MOST_PARTS) return;
    const {header, body} = readHeaders(text);
    const type = (header('content-type') ?? 'text/plain').split(';')[0].trim().toLowerCase();
    const place = header('content-disposition');
    const name = param(place, 'filename') ?? param(header('content-type'), 'name');
    if (type.startsWith('multipart/')) {
      const edge = param(header('content-type'), 'boundary');
      if (!edge) return;
      for (const part of `\n${body}`.split(`\n--${edge}`).slice(1)) if (!part.startsWith('--')) walk(part.replace(/^[^\n]*\n/, ''), depth + 1);
      return;
    }
    if (name || /^attachment/i.test(place ?? '')) {
      if (name) found.attached.push(name);
      return;
    }
    if (!type.startsWith('text/')) return;
    const way = (header('content-transfer-encoding') ?? '').toLowerCase();
    const bytes = way === 'base64' ? Buffer.from(body, 'base64') : way === 'quoted-printable' ? quoted(body) : Buffer.from(body, 'latin1');
    found.texts.push({type, text: decode(bytes, param(header('content-type'), 'charset')?.toLowerCase())});
  };
  walk(raw, 0);
  return found;
};
