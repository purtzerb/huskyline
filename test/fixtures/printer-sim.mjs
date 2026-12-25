// A pretended H2D: messages, files and camera over encrypted connections, as the client meets them. It knows only what is
// publicly documented of the real one, so passing here proves the client's logic, never the printer's own behaviour.
import {execFileSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:tls';

export const SERIAL = '094TEST00000001';
export const CODE = 'sesame12';
const md5 = text => createHash('md5').update(text).digest('hex');

const certificate = serial => {
  const folder = mkdtempSync(join(tmpdir(), 'huskyline-sim-'));
  try {
    execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${serial}`, '-keyout', join(folder, 'key'), '-out', join(folder, 'cert')], {stdio: 'ignore'});
    return {key: readFileSync(join(folder, 'key')), cert: readFileSync(join(folder, 'cert'))};
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
};

/** Whole pictures only, so the light can change between any two of them. */
const film = level => {
  const video = execFileSync('/opt/homebrew/bin/ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=0x${level}:s=320x208:r=10:d=1`, '-vf', 'noise=alls=12:allf=t', '-c:v', 'libx264', '-g', '1', '-bf', '0', '-pix_fmt', 'yuv420p', '-x264-params', 'sliced-threads=0:slices=1', '-bsf:v', 'dump_extra', '-f', 'h264', 'pipe:1'], {maxBuffer: 1 << 26});
  const starts = [];
  for (let at = video.indexOf('\0\0\x01'); at >= 0; at = video.indexOf('\0\0\x01', at + 3)) starts.push(at + 3);
  const units = starts.map((from, i) => {
    let to = i + 1 < starts.length ? starts[i + 1] - 3 : video.length;
    while (video[to - 1] === 0) to--;
    return video.subarray(from, to);
  });
  const pictures = [[]];
  for (const unit of units) {
    pictures.at(-1).push(unit);
    if ((unit[0] & 31) === 5) pictures.push([]);
  }
  return pictures.filter(p => p.some(u => (u[0] & 31) === 5));
};
let films;

const heat = (now, wanted = 0) => wanted * 65536 + now;
export const idle = () => ({
  command: 'push_status', gcode_state: 'IDLE', subtask_name: '', layer_num: 0, total_layer_num: 0, mc_percent: 0, mc_remaining_time: 0, print_error: 0, hms: [],
  // The bit for signed commands is off: Developer Mode.
  fun: '18FFF9CFF', fun2: '2000', stat: '6382181F0', cfg: '3C5FDAD9', aux: '2001004', home_flag: 256,
  xcam: {cfg: (1 << 7) | (1 << 20) | (1 << 21), buildplate_marker_detector: true},
  ipcam: {rtsp_url: 'rtsps://192.168.1.50:322/streaming/live/1'},
  lights_report: [{node: 'chamber_light', mode: 'on'}, {node: 'chamber_light2', mode: 'on'}],
  device: {
    bed: {info: {temp: heat(22)}}, ctc: {info: {temp: heat(24)}},
    extruder: {info: [{id: 0, temp: heat(25)}, {id: 1, temp: heat(26)}]}, nozzle: {info: [{id: 0, diameter: 0.4, type: 'HS01'}, {id: 1, diameter: 0.4, type: 'HS01'}]},
  },
  ams: {ams_exist_bits: '1', tray_exist_bits: '3', ams: [{id: '0', info: '2003', tray: [
    {id: '0', tray_type: 'PLA', tray_sub_brands: 'PLA Basic', tray_info_idx: 'GFA00', tray_color: '000000FF', remain: 50, tray_weight: '1000'},
    {id: '1', tray_type: 'PETG', tray_sub_brands: 'PETG HF', tray_info_idx: 'GFG02', tray_color: 'FFFFFFFF', remain: -1, tray_weight: '0'},
    {id: '2'}, {id: '3'},
  ]}]},
  vir_slot: [],
});

/**
 * `is` can be changed while it runs: {lightWorks, frozen, onOrder: 'start' | 'refuse' | 'silent' | 'drop', stick, damage}, and
 * mute: tells nothing of itself but obeys · deaf: keeps the connection and answers nothing at all · drops: so many pauses and
 * stops break the connection first · alone: a change is told only to who asked for it · stuck: takes no more of a file ·
 * noResume: refuses to go on · cuts: closes a file's connection before it says that it is ready · burst: the camera sends what it kept, all at once, and then nothing · dark: its light is off, as when idle.
 * `heard` lists every command, `files` what is on the stick.
 */
export const pretendPrinter = async (is = {}) => {
  films ??= {light: film('a0a0a0'), dark: film('303030')};
  const keys = certificate(SERIAL);
  const report = idle();
  const heard = [];
  const files = new Map();
  const open = new Set();
  let light = !is.dark;
  if (is.dark) report.lights_report = report.lights_report.map(l => ({...l, mode: 'off'}));
  const lines = new Set();
  const servers = new Set();
  const sockets = server => server.on('secureConnection', s => {
    open.add(s);
    s.on('error', () => {});
    s.on('close', () => open.delete(s));
  });
  const make = onSocket => {
    const server = createServer({...keys, maxVersion: 'TLSv1.2', ALPNProtocols: undefined}, onSocket);
    sockets(server);
    servers.add(server);
    server.on('tlsClientError', () => {});
    return new Promise(done => server.listen(0, '127.0.0.1', () => done(server)));
  };

  // ── Messages
  const text = value => Buffer.concat([Buffer.from([value.length >> 8, value.length & 255]), Buffer.from(value)]);
  const packet = (type, body) => {
    const size = [];
    let left = body.length;
    do {
      size.push((left & 127) | (left > 127 ? 128 : 0));
      left >>= 7;
    } while (left);
    return Buffer.concat([Buffer.from([type, ...size]), body]);
  };
  const tell = (message, to = lines) => {
    const bytes = packet(0x30, Buffer.concat([text(`device/${SERIAL}/report`), Buffer.from(JSON.stringify(message))]));
    // Two pieces, as large messages arrive.
    for (const s of to) s.write(bytes.subarray(0, 20)) && s.write(bytes.subarray(20));
  };
  const change = values => {
    Object.assign(report, values);
    tell({print: {command: 'push_status', ...values}});
  };
  const obey = (section, body, socket) => {
    if (is.mute && ['pushall', 'get_version'].includes(body.command)) return undefined;
    if (body.command === 'pushall') return tell({print: report}, [socket]);
    if (body.command === 'get_version') return tell({info: {command: 'get_version', sequence_id: body.sequence_id, module: [{name: 'ota', product_name: is.model ?? 'Bambu Lab H2D', sw_ver: '01.04.20.00'}]}}, [socket]);
    heard.push({section, ...body});
    const reply = (result, more) => tell({[section]: {command: body.command, sequence_id: body.sequence_id, result, ...more}}, [socket]);
    if (body.command === 'ledctrl') {
      if (body.led_node === 'chamber_light' && is.lightWorks !== false) light = body.led_mode === 'on';
      change({lights_report: report.lights_report.map(l => (l.node === body.led_node ? {...l, mode: body.led_mode} : l))});
      return reply('success');
    }
    if (body.command === 'project_file') {
      if (is.onOrder === 'refuse') return reply('fail', {reason: 'mqtt message verify failed'});
      if (is.onOrder === 'silent') return undefined;
      if (is.onOrder === 'drop') return socket.destroy();
      reply('success');
      return change({gcode_state: 'PREPARE', subtask_name: body.subtask_name});
    }
    if (['pause', 'stop'].includes(body.command) && is.drops-- > 0) return socket.destroy();
    if (body.command === 'resume' && is.noResume) return reply('fail', {reason: 'not now'});
    const next = {pause: ['RUNNING', 'PREPARE'].includes(report.gcode_state) && 'PAUSE', resume: 'RUNNING', stop: 'FAILED'}[body.command];
    reply('success');
    if (next && is.alone) {
      report.gcode_state = next;
      tell({print: {command: 'push_status', gcode_state: next}}, [socket]);
    } else if (next) change({gcode_state: next});
    return undefined;
  };
  const messages = await make(socket => {
    let held = Buffer.alloc(0);
    socket.on('close', () => lines.delete(socket));
    socket.on('data', data => {
      held = Buffer.concat([held, data]);
      for (;;) {
        let [size, at, shift] = [0, 1, 0];
        for (; ; at++, shift += 7) {
          if (at >= held.length) return;
          size |= (held[at] & 127) << shift;
          if (!(held[at] & 128)) break;
        }
        if (held.length < at + 1 + size) return;
        const [type, body] = [held[0] >> 4, held.subarray(at + 1, at + 1 + size)];
        held = held.subarray(at + 1 + size);
        if (is.deaf && type !== 1) continue;
        if (type === 1) socket.write(Buffer.from([0x20, 2, 0, body.toString('latin1').endsWith(CODE) ? 0 : 5]));
        if (type === 8) {
          lines.add(socket);
          socket.write(Buffer.from([0x90, 3, body[0], body[1], 0]));
        }
        if (type === 12) socket.write(Buffer.from([0xd0, 0]));
        if (type === 3) {
          const message = JSON.parse(body.subarray(2 + body.readUInt16BE(0)).toString());
          for (const [section, part] of Object.entries(message)) obey(section, part, socket);
        }
      }
    });
  });

  // ── Files. As on the H2D, a data connection has to carry on the encryption of the first one.
  const storage = await make(socket => {
    let waiting = null;
    let held = '';
    const say = line => socket.write(`${line}\r\n`);
    say('220 ready');
    const data = async () => {
      const server = await make(s => {
        if (!s.isSessionReused()) {
          say('522 session reuse required');
          return s.destroy();
        }
        return waiting(s);
      });
      // The data connections share the tickets of the first one.
      server.setTicketKeys(storage.getTicketKeys());
      return server;
    };
    let port;
    socket.on('data', async bytes => {
      held += bytes;
      const parts = held.split('\r\n');
      held = parts.pop();
      for (const line of parts) {
        const [verb, name] = line.split(' ');
        if (verb === 'USER') say('331 code?');
        else if (verb === 'PASS') say(name === CODE ? '230 in' : '530 no');
        else if (verb === 'PASV') {
          port = await data();
          say(`227 Passive (10,0,0,9,${port.address().port >> 8},${port.address().port & 255})`);
        } else if (verb === 'STOR') {
          if (is.stick === false) {
            say('553 could not create file');
            continue;
          }
          waiting = s => {
            if (is.stuck) return s.pause();
            if (is.cuts) {
              s.destroy();
              return setTimeout(say, 300, '150 send');
            }
            const got = [];
            s.on('data', d => got.push(d));
            s.on('end', () => {
              files.set(name, is.damage ? Buffer.concat([...got, Buffer.from('x')]) : Buffer.concat(got));
              s.end();
              port.close();
              say('226 done');
            });
            return undefined;
          };
          if (!is.cuts) say('150 send');
        } else if (verb === 'RETR') {
          waiting = s => s.end(files.get(name), () => {
            port.close();
            say('226 done');
          });
          say('150 here');
        } else if (verb === 'QUIT') socket.end();
        else say('200 ok');
      }
    });
  });

  // ── Camera
  const camera = await make(socket => {
    const nonce = randomBytes(8).toString('hex');
    let timer;
    let order = 0;
    let shown = 0;
    socket.on('close', () => clearInterval(timer));
    const rtp = (payload, last) => {
      const head = Buffer.alloc(16);
      head[0] = 0x24;
      head.writeUInt16BE(12 + payload.length, 2);
      head[4] = 0x80;
      head[5] = 96 | (last ? 128 : 0);
      head.writeUInt16BE(order++ & 0xffff, 6);
      head.writeUInt32BE(shown * 9000, 8);
      socket.write(Buffer.concat([head, payload]));
    };
    const show = () => {
      if (is.cameraStops) return;
      const roll = light ? films.light : films.dark;
      const units = is.frozen ? films.light[0] : roll[shown % roll.length];
      shown++;
      units.forEach((unit, i) => {
        const end = i === units.length - 1;
        if (unit.length <= 1400) return rtp(unit, end);
        for (let at = 1; at < unit.length; at += 1400) {
          const to = Math.min(at + 1400, unit.length);
          rtp(Buffer.concat([Buffer.from([(unit[0] & 0xe0) | 28, (unit[0] & 31) | (at === 1 ? 128 : 0) | (to === unit.length ? 64 : 0)]), unit.subarray(at, to)]), end && to === unit.length);
        }
        return undefined;
      });
    };
    socket.on('data', data => {
      const head = data.toString();
      const [method, url] = head.split(' ');
      const number = head.match(/CSeq: (\d+)/)[1];
      const say = (status, more = '', body = '') => socket.write(`RTSP/1.0 ${status}\r\nCSeq: ${number}\r\n${more}${body && `Content-Length: ${body.length}\r\n`}\r\n${body}`);
      const proof = md5(`${md5(`bblp:cam:${CODE}`)}:${nonce}:${md5(`${method}:${url}`)}`);
      if (method === 'OPTIONS') return say('200 OK', 'Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN\r\n');
      if (!head.includes(proof)) return say('401 Unauthorized', `WWW-Authenticate: Digest realm="cam", nonce="${nonce}"\r\n`);
      if (method === 'DESCRIBE') return say('200 OK', 'Content-Type: application/sdp\r\n', 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=camera\r\nc=IN IP4 0.0.0.0\r\nt=0 0\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=fmtp:96 packetization-mode=1\r\na=control:track1\r\n');
      if (method === 'SETUP') return say('200 OK', 'Session: 7;timeout=60\r\nTransport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n');
      say('200 OK');
      if (method === 'PLAY' && is.burst) for (let i = 0; i < 30; i++) show();
      else if (method === 'PLAY') timer = setInterval(show, 100);
      return undefined;
    });
  });

  return {
    ports: {messages: messages.address().port, files: storage.address().port, camera: camera.address().port},
    is, report, heard, files, change,
    ordered: () => heard.filter(h => h.command === 'project_file'),
    /** The network goes away and nothing answers any more. */
    vanish: () => {
      for (const s of open) s.destroy();
      for (const server of servers) server.close();
    },
    close: () => {
      for (const s of open) s.destroy();
      for (const server of servers) server.close();
    },
  };
};
