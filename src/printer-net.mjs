import {createHash, randomBytes, timingSafeEqual, X509Certificate} from 'node:crypto';
import {createSocket} from 'node:dgram';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {isIP} from 'node:net';
import {connect as tlsConnect} from 'node:tls';
import {expand, PRIVATE, SETTINGS} from './util.mjs';

/**
 * The three doors a Bambu Lab printer opens on the local network: messages (MQTT, 8883), files (FTPS, 990) and the camera
 * (RTSPS, 322). All ask for the user "bblp" and the access code, which is only ever sent after the printer has shown the
 * certificate that was noted when it was set up. It is never an argument of a program, and no error here repeats it.
 *
 * Protocol facts: github.com/Doridian/OpenBambuAPI, github.com/greghesp/ha-bambulab (MIT) and Bambu Studio's source.
 */

export const PORTS = {messages: 8883, files: 990, camera: 322};
const USER = 'bblp';
const PATIENCE = 15_000;

/** What went wrong, in words for a person. */
export class PrinterError extends Error {}
const fail = message => {
  throw new PrinterError(message);
};

const privateAddress = host => {
  if (isIP(host) !== 4) return false;
  const [a, b] = host.split('.').map(Number);
  // The last is Tailscale's own range.
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b < 128);
};
/** The printer is reached at home or through Tailscale, never over the open internet. */
export const checkAddress = host => (privateAddress(host) ? host : fail('Give the printer\'s address at home, such as 192.168.1.50. It is never reached over the open internet'));

/** Old key sizes and TLS 1.2 are what the H2D's firmware speaks. Who it is gets checked by its certificate instead. */
const TLS = {rejectUnauthorized: false, maxVersion: 'TLSv1.2', ciphers: 'DEFAULT:@SECLEVEL=0'};

const reasonOf = error => ({ECONNREFUSED: 'it refused the connection', EHOSTUNREACH: 'there is no way to it. On this Mac, allow Terminal and Tern under System Settings > Privacy & Security > Local Network', ENETUNREACH: 'this Mac is not on a network', ETIMEDOUT: 'it did not answer', ECONNRESET: 'it closed the connection'})[error?.code] ?? 'the connection failed';

const sameText = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** An encrypted connection to the printer that was set up, or none. Nothing is sent before its certificate was checked. */
const openTls = ({host, port, serial, certificate, session, what, patience = PATIENCE}) => new Promise((done, stop) => {
  const socket = tlsConnect({host, port, servername: serial, session, ...TLS});
  const timer = setTimeout(() => end('it did not answer'), patience);
  const end = why => {
    clearTimeout(timer);
    socket.destroy();
    stop(new PrinterError(`The printer's ${what} could not be reached: ${why}`));
  };
  socket.once('error', error => end(reasonOf(error)));
  socket.once('close', () => end('it closed the connection'));
  socket.once('secureConnect', () => {
    const shown = socket.getPeerCertificate()?.fingerprint256;
    // A resumed connection needs the keys of the one that was checked.
    if (certificate && !(session && socket.isSessionReused()) && !(shown && sameText(shown, certificate))) return end('something else answered at its address, or the printer has a new certificate. Set it up again if you updated or reset it');
    socket.removeAllListeners('close').removeAllListeners('error');
    clearTimeout(timer);
    socket.on('error', () => socket.destroy());
    done(socket);
  });
});

/** Bambu Lab's own certificates. They are part of Bambu Studio, so they are taken from there and not passed on here. */
const MAKER = expand(SETTINGS.printer?.makerCertificates ?? join(PRIVATE, 'printer-ca.pem'));

/** The certificate at an address, and whether Bambu Lab issued it. Sends nothing secret. */
export const readCertificate = async ({host, serial, port = PORTS.messages}) => {
  const socket = await openTls({host, port, serial, what: 'messages'});
  const own = socket.getPeerCertificate(true);
  socket.destroy();
  if (own?.subject?.CN !== serial) fail('Another serial number answered at that address. Compare both with the printer\'s screen');
  const makers = [...(await readFile(MAKER, 'utf8').catch(() => fail(`Bambu Lab's certificates are not at ${MAKER}. Bambu Studio brings them along: copy its Contents/Resources/cert/printer.cer there`))).matchAll(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g)].map(([pem]) => new X509Certificate(pem));
  const signedBy = (raw, by) => {
    const cert = new X509Certificate(raw);
    return by.some(maker => cert.checkIssued(maker) && cert.verify(maker.publicKey));
  };
  const middle = own.issuerCertificate?.raw && own.issuerCertificate !== own ? own.issuerCertificate.raw : null;
  return {certificate: own.fingerprint256, byBambu: signedBy(own.raw, makers) || Boolean(middle && signedBy(middle, makers) && signedBy(own.raw, [new X509Certificate(middle)]))};
};

/** Printers call out their address, serial number and model every few seconds. */
export const findPrinters = ({seconds = 20, port = 2021} = {}) => new Promise((done, stop) => {
  const found = new Map();
  const socket = createSocket({type: 'udp4', reuseAddr: true});
  const end = () => {
    socket.close();
    done([...found.values()]);
  };
  const timer = setTimeout(end, seconds * 1000);
  socket.on('error', () => {
    clearTimeout(timer);
    stop(new PrinterError('This Mac could not listen for printers. Give "address" and "serial" from the printer\'s screen instead'));
  });
  socket.on('message', data => {
    const field = name => data.toString('latin1').match(new RegExp(`^${name}:\\s*(.+?)\\s*$`, 'mi'))?.[1];
    const [serial, address] = [field('USN'), field('Location')];
    if (/^[\w-]{8,32}$/.test(serial ?? '') && privateAddress(address)) found.set(serial, {address, serial, model: field('DevModel\\.bambu\\.com'), name: field('DevName\\.bambu\\.com')?.slice(0, 60)});
  });
  socket.bind(port);
});

// ── Messages ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const sized = text => {
  const bytes = Buffer.from(text);
  return Buffer.concat([Buffer.from([bytes.length >> 8, bytes.length & 255]), bytes]);
};
const packet = (type, ...parts) => {
  const body = Buffer.concat(parts);
  const length = [];
  let left = body.length;
  do {
    length.push((left & 127) | (left > 127 ? 128 : 0));
    left >>= 7;
  } while (left);
  return Buffer.concat([Buffer.from([type, ...length]), body]);
};

/** Cuts a stream of bytes into MQTT packets. */
const packets = onPacket => {
  let held = Buffer.alloc(0);
  return data => {
    held = held.length ? Buffer.concat([held, data]) : data;
    for (;;) {
      let [length, at, shift] = [0, 1, 0];
      for (;; at++, shift += 7) {
        if (at >= held.length) return;
        length |= (held[at] & 127) << shift;
        if (!(held[at] & 128)) break;
        if (shift > 20) throw new Error('not MQTT');
      }
      if (held.length < at + 1 + length) return;
      onPacket(held[0], held.subarray(at + 1, at + 1 + length));
      held = held.subarray(at + 1 + length);
    }
  };
};

const isPlain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
/** The printer tells only what changed. Lists whose entries carry an id are joined entry by entry. */
export const joined = (old, news) => {
  // A slot that was emptied is told by its number alone, at most with a state.
  if (old?.tray_type !== undefined && isPlain(news) && Object.keys(news).every(k => k === 'id' || k === 'state')) return news;
  if (isPlain(old) && isPlain(news)) return {...old, ...Object.fromEntries(Object.entries(news).map(([k, v]) => [k, joined(old[k], v)]))};
  if (Array.isArray(old) && Array.isArray(news) && news.length && news.every(n => isPlain(n) && 'id' in n)) {
    const rest = old.filter(o => !news.some(n => n.id === o?.id));
    // A shorter list may name only what changed; what is really gone is told by other fields.
    return news.map(n => joined(old.find(o => o?.id === n.id), n)).concat(rest).sort((a, b) => Number(a.id) - Number(b.id));
  }
  return news;
};

/**
 * An open line to the printer. `report()` is everything it has told so far, with when it last spoke. `send` gives the
 * printer's own answer, or null when none came: then nobody knows whether it took the command. `quick` is for stopping: the
 * line is given as soon as the printer let us in, before it told anything.
 */
export const openLine = async ({host, serial, code, certificate, ports = PORTS, patience = PATIENCE, quick = false, onReport = () => {}}) => {
  const socket = await openTls({host, port: ports.messages, serial, certificate, what: 'messages', patience});
  let report = {};
  let info = null;
  let full = false;
  let heardAt = 0;
  /** When anything at all last came, also the answer to a ping. */
  let aliveAt = Date.now();
  let open = true;
  let count = Date.now() % 1_000_000;
  const waiting = new Map();
  let wake = () => {};

  const greeting = new Promise((done, stop) => {
    const take = packets((head, body) => {
      aliveAt = Date.now();
      const type = head >> 4;
      if (type === 2) return body[1] === 0 ? done() : stop(new PrinterError('The printer refused the access code. It changes when LAN Only is switched: read it on the screen and set the printer up again'));
      if (type !== 3) return;
      const topic = body.readUInt16BE(0);
      let message;
      try {
        message = JSON.parse(body.subarray(2 + topic + (head & 6 ? 2 : 0)).toString('utf8'));
      } catch {
        return;
      }
      heardAt = Date.now();
      for (const part of Object.values(message)) if (isPlain(part) && part.sequence_id !== undefined && part.result !== undefined) waiting.get(String(part.sequence_id))?.(part);
      if (message.info?.command === 'get_version') info = message.info;
      if (message.print?.command === 'push_status') {
        report = joined(report, message.print);
        // The first message can be a small change; only a whole one has all of these.
        full ||= Boolean(message.print.gcode_state && message.print.device && message.print.home_flag !== undefined);
        onReport(report);
      }
      wake();
    });
    socket.on('data', data => {
      try {
        take(data);
      } catch {
        socket.destroy();
      }
    });
    socket.once('close', () => stop(new PrinterError('The printer closed the connection. Is Developer Mode on, and is the access code right?')));
  });
  greeting.catch(() => {});
  // A connection can die without a word, as when the Wi-Fi goes. A ping without an answer shows it.
  const ping = setInterval(() => (Date.now() - aliveAt > patience * 2.2 ? socket.destroy() : socket.write(packet(0xc0))), patience);
  socket.once('close', () => {
    open = false;
    clearInterval(ping);
    for (const answer of waiting.values()) answer(null);
    wake();
  });
  const close = () => socket.destroy();

  const publish = message => {
    if (!open) fail('The connection to the printer was lost');
    socket.write(packet(0x30, sized(`device/${serial}/request`), Buffer.from(JSON.stringify(message))));
  };
  const send = (section, command, {wait = 8000} = {}) => new Promise((done, stop) => {
    const id = String(++count);
    const finish = answer => {
      clearTimeout(timer);
      waiting.delete(id);
      done(answer);
    };
    const timer = setTimeout(finish, wait, null);
    waiting.set(id, finish);
    try {
      publish({[section]: {sequence_id: id, ...command}});
    } catch (error) {
      clearTimeout(timer);
      waiting.delete(id);
      stop(error);
    }
  });
  /** Waits until what the printer tells fits. False when it did not in time. */
  const until = async (fits, wait = patience) => {
    const last = Date.now() + wait;
    for (;;) {
      if (fits(report)) return true;
      const left = last - Date.now();
      if (!open || left <= 0) return false;
      await new Promise(done => {
        const timer = setTimeout(done, left);
        wake = () => {
          clearTimeout(timer);
          done();
        };
      });
    }
  };
  const askAll = () => publish({pushing: {sequence_id: String(++count), command: 'pushall', version: 1, push_target: 1}});
  /** Has it tell everything anew, and forgets what it said before. False when it did not. */
  const refresh = () => {
    if (!open) return false;
    report = {};
    full = false;
    askAll();
    return until(() => full);
  };

  try {
    const late = setTimeout(close, patience);
    // Keep-alive 45 seconds, a clean session, a user name and a password.
    socket.write(packet(0x10, sized('MQTT'), Buffer.from([4, 0xc2, 0, 45]), sized(`huskyline-${randomBytes(4).toString('hex')}`), sized(USER), sized(code)));
    await greeting.finally(() => clearTimeout(late));
    socket.write(packet(0x82, Buffer.from([0, 1]), sized(`device/${serial}/report`), Buffer.from([0])));
    if (!quick) askAll();
    if (!quick) publish({info: {sequence_id: String(++count), command: 'get_version'}});
    if (!quick && !(await until(() => full))) fail('The printer let us in but told nothing. Is the serial number right?');
    if (!quick) await until(() => info, 3000);
  } catch (error) {
    close();
    throw error;
  }
  return {report: () => report, info: () => info, heardAt: () => heardAt, isOpen: () => open, send, until, askAll, refresh, close};
};

// ── Files ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Puts a file on the printer's USB stick and reads it back, so that what gets printed is what was checked. */
export const putFile = async ({host, serial, code, certificate, ports = PORTS, patience = PATIENCE}, name, bytes) => {
  if (!/^[\w.-]{1,100}$/.test(name)) fail('That name does not work on the printer');
  const socket = await openTls({host, port: ports.files, serial, certificate, what: 'file storage', patience});
  let held = '';
  let answers = [];
  let next = () => {};
  socket.on('data', data => {
    held += data.toString('latin1');
    const lines = held.split('\r\n');
    held = lines.pop();
    answers.push(...lines.filter(l => /^\d{3} /.test(l)));
    next();
  });
  let closed = false;
  /** The connection that carries the file, while there is one. */
  let data = null;
  socket.once('close', () => {
    closed = true;
    data?.destroy();
    next();
  });
  /** The next answer, which must start with one of these. */
  const expect = async (kinds, what, wait = patience) => {
    const last = Date.now() + wait;
    while (!answers.length) {
      if (closed || Date.now() >= last) fail(`The printer's file storage stopped answering while ${what}`);
      await new Promise(done => {
        const timer = setTimeout(done, last - Date.now());
        next = () => {
          clearTimeout(timer);
          done();
        };
      });
    }
    const line = answers.shift();
    if (!kinds.some(k => line.startsWith(k))) {
      fail(line.startsWith('530') ? 'The printer refused the access code for its files' : line.startsWith('553') || line.startsWith('550') ? 'The printer cannot store the file. Is a USB stick in it?' : `The printer's file storage said ${line.slice(0, 3)} while ${what}`);
    }
    return line;
  };
  const say = (line, kinds, what) => {
    socket.write(`${line}\r\n`);
    return expect(kinds, what);
  };
  const transfer = async (command, what, work) => {
    const [, high, low] = (await say('PASV', ['227'], what)).match(/(\d+),(\d+)\)/) ?? fail('The printer named no port for the file');
    // Its answer goes ahead of the data connection: the H2D waits for the command before it opens the encryption.
    socket.write(`${command}\r\n`);
    data = await openTls({host, port: Number(high) * 256 + Number(low), serial, certificate, session: socket.getSession(), what: 'file storage', patience});
    let still = false;
    // So long without a byte either way.
    data.setTimeout(patience, () => {
      still = true;
      data.destroy();
    });
    await expect(['150', '125'], what);
    if (data.destroyed) fail(`The printer closed the file connection while ${what}`);
    const result = await work(data);
    if (still || closed) fail(`The printer's file storage stopped answering while ${what}`);
    // It may say 426 for a connection that was closed without a goodbye; the read-back tells whether all is there.
    await expect(['226', '250', '426'], what, 120_000);
    return result;
  };
  try {
    await expect(['220'], 'greeting');
    await say(`USER ${USER}`, ['331'], 'signing in');
    await say(`PASS ${code}`, ['230'], 'signing in');
    await say('PBSZ 0', ['200'], 'signing in');
    await say('PROT P', ['200'], 'signing in');
    await say('TYPE I', ['200'], 'signing in');
    await transfer(`STOR ${name}`, 'sending the file', to => new Promise(done => {
      to.once('close', done);
      // In pieces, so that a slow stick is told apart from one that takes nothing any more.
      let from = 0;
      const more = () => {
        while (from < bytes.length) if (!to.write(bytes.subarray(from, (from += 65_536)))) return void to.once('drain', more);
        to.end();
      };
      more();
    }));
    const hash = await transfer(`RETR ${name}`, 'reading the file back', from => new Promise(done => {
      const sum = createHash('sha256');
      from.on('data', d => sum.update(d));
      from.once('close', () => done(sum.digest('hex')));
    }));
    if (hash !== createHash('sha256').update(bytes).digest('hex')) fail('The file on the printer is not the one that was sent. Nothing was started');
    socket.write('QUIT\r\n');
  } finally {
    data?.destroy();
    socket.destroy();
  }
};

// ── Camera ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const md5 = text => createHash('md5').update(text).digest('hex');
const START = Buffer.from([0, 0, 0, 1]);

/** Puts the pieces of RTP packets together again. Each finished frame is H.264 with start codes. */
const frames = (extra, onFrame) => {
  let parts = [];
  let piece = null;
  let last = -1;
  let broken = false;
  let begun = false;
  return rtp => {
    if (rtp.length < 13) return;
    const order = rtp.readUInt16BE(2);
    if (last >= 0 && order !== ((last + 1) & 0xffff)) broken = true;
    last = order;
    const start = 12 + (rtp[0] & 15) * 4 + (rtp[0] & 16 ? 4 + rtp.readUInt16BE(14 + (rtp[0] & 15) * 4) * 4 : 0);
    const body = rtp.subarray(start, rtp[0] & 32 ? rtp.length - rtp.at(-1) : rtp.length);
    const kind = body[0] & 31;
    if (kind === 24) {
      for (let at = 1; at + 2 < body.length;) {
        const size = body.readUInt16BE(at);
        parts.push(body.subarray(at + 2, at + 2 + size));
        at += 2 + size;
      }
    } else if (kind === 28) {
      if (body[1] & 128) piece = [Buffer.from([(body[0] & 0xe0) | (body[1] & 31)])];
      piece?.push(body.subarray(2));
      if (body[1] & 64 && piece) {
        parts.push(Buffer.concat(piece));
        piece = null;
      }
    } else if (kind > 0 && kind < 24) parts.push(body);
    if (!(rtp[1] & 128)) return;
    const whole = parts.some(p => (p[0] & 31) === 5);
    // A frame that builds on a lost one is no picture. The next whole one starts afresh.
    if (whole) broken = false;
    if (!broken && (begun || whole) && parts.length) {
      onFrame({at: Date.now(), stamp: rtp.readUInt32BE(4), whole, data: Buffer.concat([...(begun ? [] : extra), ...parts].flatMap(p => [START, p]))});
      begun = true;
    }
    parts = [];
  };
};

/**
 * Opens the camera and gives each frame as it arrives, with this Mac's clock beside it. The code goes to the printer inside
 * the encrypted connection only, so no other program is ever handed an address with it.
 */
export const openCamera = async ({host, serial, code, certificate, ports = PORTS}, onFrame) => {
  const socket = await openTls({host, port: ports.camera, serial, certificate, what: 'camera'}).catch(error => fail(`${error.message}. On the printer: Settings > LAN Only > LAN Only Liveview must be on`));
  const url = `rtsps://${host}:${ports.camera}/streaming/live/1`;
  let held = Buffer.alloc(0);
  let order = 0;
  let session = '';
  let asked = null;
  let onRtp = () => {};
  let answer = () => {};
  let open = true;
  socket.on('data', data => {
    held = held.length ? Buffer.concat([held, data]) : data;
    for (;;) {
      if (held[0] === 0x24) {
        if (held.length < 4 || held.length < 4 + held.readUInt16BE(2)) return;
        const size = held.readUInt16BE(2);
        if (held[1] === 0) onRtp(held.subarray(4, 4 + size));
        held = held.subarray(4 + size);
        continue;
      }
      const end = held.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = held.subarray(0, end).toString('latin1');
      const size = Number(head.match(/^content-length:\s*(\d+)/im)?.[1] ?? 0);
      if (held.length < end + 4 + size) return;
      const body = held.subarray(end + 4, end + 4 + size).toString('utf8');
      held = held.subarray(end + 4 + size);
      answer({status: Number(head.split(' ')[1]), head, body});
    }
  });
  socket.once('close', () => {
    open = false;
    answer(null);
  });
  const sign = (method, to) => {
    if (!asked) return '';
    if (asked.basic) return `Authorization: Basic ${Buffer.from(`${USER}:${code}`).toString('base64')}\r\n`;
    const response = md5(`${md5(`${USER}:${asked.realm}:${code}`)}:${asked.nonce}:${md5(`${method}:${to}`)}`);
    return `Authorization: Digest username="${USER}", realm="${asked.realm}", nonce="${asked.nonce}", uri="${to}", response="${response}"\r\n`;
  };
  const ask = async (method, to, more = '') => {
    const reply = await new Promise(done => {
      const timer = setTimeout(done, PATIENCE, null);
      answer = value => {
        clearTimeout(timer);
        done(value);
      };
      socket.write(`${method} ${to} RTSP/1.0\r\nCSeq: ${++order}\r\nUser-Agent: huskyline\r\n${session && `Session: ${session}\r\n`}${sign(method, to)}${more}\r\n`);
    });
    if (!reply) fail('The printer\'s camera stopped answering');
    if (reply.status === 401 && !asked) {
      const wanted = reply.head.match(/^www-authenticate:\s*digest\s+(.+)$/im)?.[1];
      asked = wanted ? {realm: wanted.match(/realm="([^"]*)"/)?.[1] ?? '', nonce: wanted.match(/nonce="([^"]*)"/)?.[1] ?? ''} : {basic: true};
      return ask(method, to, more);
    }
    if (reply.status === 401) fail('The printer\'s camera refused the access code');
    if (reply.status !== 200) fail(`The printer's camera said ${reply.status}`);
    return reply;
  };
  try {
    const {head, body} = await ask('DESCRIBE', url, 'Accept: application/sdp\r\n');
    const video = body.slice(body.search(/^m=video/m));
    if (!/H264\/90000/i.test(video)) fail('The camera sends a kind of video this program does not know');
    const base = (head.match(/^content-base:\s*(\S+)/im)?.[1] ?? url).replace(/\/$/, '');
    const track = video.match(/^a=control:(\S+)/m)?.[1] ?? '';
    const sets = (video.match(/sprop-parameter-sets=([^;\s]+)/)?.[1] ?? '').split(',').filter(Boolean).map(s => Buffer.from(s, 'base64'));
    const setup = await ask('SETUP', /^rtsps?:/.test(track) ? track : `${base}/${track}`, 'Transport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n');
    session = setup.head.match(/^session:\s*([^;\s]+)/im)?.[1] ?? '';
    onRtp = frames(sets, onFrame);
    await ask('PLAY', base, 'Range: npt=0.000-\r\n');
  } catch (error) {
    socket.destroy();
    throw error;
  }
  return {isOpen: () => open, close: () => socket.destroy()};
};
