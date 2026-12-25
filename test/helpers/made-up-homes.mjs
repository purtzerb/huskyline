import {execFileSync} from 'node:child_process';
import {mkdirSync, utimesSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

/** Three people who do not exist, with what would lie on their Macs. For trying out the first hour. */

const DAY = 86_400_000;
const at = (days, hour = 10) => new Date(new Date(Date.now() - days * DAY).setHours(hour, 0, 0, 0));

const tools = home => {
  const put = (file, content = '') => {
    mkdirSync(dirname(join(home, file)), {recursive: true});
    writeFileSync(join(home, file), content);
  };
  const git = (folder, args, env = {}) => execFileSync('git', ['-C', join(home, folder), ...args], {env: {...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', ...env}, stdio: 'ignore'});
  const repo = (folder, me, {files = {}, remote, commits = 12, others = []} = {}) => {
    mkdirSync(join(home, folder), {recursive: true});
    git(folder, ['init', '-q', '-b', 'main']);
    git(folder, ['config', 'user.email', me.email]);
    if (remote) git(folder, ['remote', 'add', 'origin', remote]);
    for (const [name, content] of Object.entries(files)) put(`${folder}/${name}`, content);
    git(folder, ['add', '-A']);
    for (let i = commits; i > 0; i--) {
      const who = others.length && i % 4 === 0 ? others[i % others.length] : me;
      const when = at(i * 3, 9 + (i % 9)).toISOString();
      git(folder, ['commit', '-qm', `Step ${i}`, '--allow-empty'], {GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when});
    }
  };
  let n = 0;
  const mail = (box, days, hour, {from, to, subject, id, re}, body) => {
    const when = at(days, hour);
    const text = Buffer.from(`From: ${from}\r\nTo: ${to}\r\nSubject: ${subject}\r\nDate: ${when.toUTCString()}\r\nMessage-ID: <${id}>\r\n${re ? `In-Reply-To: <${re}>\r\n` : ''}Content-Type: text/plain; charset=utf-8\r\n\r\n${body}`);
    const file = `Library/Mail/V10/0A1B2C3D-0000-4000-8000-000000000001/${box}.mbox/X/Data/Messages/${++n}.emlx`;
    put(file, Buffer.concat([Buffer.from(`${text.length}\n`), text, Buffer.from('<plist></plist>')]));
    utimesSync(join(home, file), when, when);
  };
  return {put, repo, mail};
};

export const HOMES = {
  developer: home => {
    const {put, repo} = tools(home);
    const me = {name: 'Noa Berg', email: 'noa@example.com'};
    repo('code/tidepool', me, {remote: 'git@github.com:noaberg/tidepool.git', others: [{name: 'Ilse Kron', email: 'ilse@example.org'}], files: {
      'README.md': '# Tidepool\n\nTells surfers when the tide is right at their beach.\n', 'package.json': JSON.stringify({name: 'tidepool', homepage: 'https://tidepool.test'}),
      'TODO.md': '# Todo\n- [ ] Show the tide in feet as well\n- [ ] The widget is empty after midnight\n- [x] Dark icon\n',
    }});
    put('.config/gh/hosts.yml', 'x');
    put('bin/gh');
    return {me, work: ['~/code'], events: []};
  },
  agency: home => {
    const {put, repo} = tools(home);
    const me = {name: 'Marta Oduya', email: 'marta@studio.example'};
    const team = [{name: 'Jonas Pell', email: 'jonas@studio.example'}, {name: 'Aiko Sand', email: 'aiko@studio.example'}];
    const at4 = name => `git@github.com:studio-north/${name}.git`;
    repo('Clients/bakery/web', me, {remote: at4('bakery-web'), others: team, files: {'README.md': '# Bakery\n\nThe web shop of a bakery with three branches.\n', 'TODO.md': '- [ ] Opening hours over New Year\n'}});
    repo('Clients/bakery/orders', me, {remote: at4('orders'), others: team, files: {'README.md': '# Orders\n'}});
    repo('Clients/museum-site', me, {remote: at4('museum-site'), others: team, files: {'README.md': '# Museum\n\nSite and tickets of the harbour museum.\n'}});
    repo('Clients/museum-api', me, {remote: at4('museum-api'), files: {'README.md': '# API\n'}});
    repo('Clients/dentist', me, {remote: at4('dentist'), files: {'README.md': '# Dentist\n\nBooking for a dentist in town.\n'}});
    repo('Clients/choir', me, {remote: at4('choir'), files: {'README.md': '# Choir\n'}});
    put('bin/vercel');
    put('Library/Application Support/com.vercel.cli/auth.json', 'x');
    return {me, work: ['~/Clients'], events: Array.from({length: 6}, (_, i) => ({id: `${i}`, summary: 'Monday round', start: {dateTime: at(i * 7).toISOString()}, attendees: [{email: me.email, self: true}, ...team.map(p => ({email: p.email, displayName: p.name}))]}))};
  },
  office: home => {
    const {mail} = tools(home);
    const me = {name: 'Rolf Amsel', email: 'rolf@example.net'};
    const mine = `Rolf Amsel <${me.email}>`;
    const [vera, otto] = ['Vera Lund <vera@caterer.example>', '"Quist, Otto" <otto@hall.example>'];
    mail('INBOX', 6, 14, {from: vera, to: mine, subject: 'Menu for the club evening', id: 'm1'}, 'Hello Rolf, here are three menus.');
    mail('Sent Messages', 5, 9, {from: mine, to: vera, subject: 'Re: Menu for the club evening', id: 'm2', re: 'm1'}, 'Thank you, the second one looks good.');
    mail('INBOX', 4, 11, {from: vera, to: mine, subject: 'Re: Menu for the club evening', id: 'm3', re: 'm2'}, 'Lovely. How many people will come?');
    mail('INBOX', 9, 10, {from: otto, to: mine, subject: 'Hall on the 14th', id: 'h1'}, 'The hall is free. Shall I keep it?');
    mail('Sent Messages', 8, 10, {from: mine, to: otto, subject: 'Re: Hall on the 14th', id: 'h2', re: 'h1'}, 'Yes please, from six.');
    mail('INBOX', 3, 8, {from: 'Offers <no-reply@shop.example>', to: mine, subject: 'Only today', id: 'x1'}, 'Buy now?');
    for (let i = 0; i < 32; i++) mail('Sent Messages', (i % 25) + 1, 8 + (i % 12), {from: mine, to: i % 2 ? vera : otto, subject: `Club ${i}`, id: `s${i}`}, 'See you there.');
    return {me, work: [], events: [
      {id: '1', summary: 'Hall, look at it together', location: 'Hall by the old church, Elmsworth', start: {dateTime: at(-3, 17).toISOString()}, attendees: [{email: me.email, self: true}, {email: 'otto@hall.example', displayName: 'Otto Quist'}]},
      {id: '2', summary: 'Club evening', location: 'Hall by the old church, Elmsworth', start: {dateTime: at(-12, 18).toISOString()}},
    ]};
  },
};
