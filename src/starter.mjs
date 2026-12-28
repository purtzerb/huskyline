import {execFile} from 'node:child_process';
import {answering} from './beside.mjs';

/**
 * Starts programs for the server. The start of a program holds up the one that starts it, the longer the more memory that one has: with the
 * server's half a gigabyte about 30 ms each on a busy Mac, and it starts hundreds, while every page waits.
 */
answering(({command, args, options: {env, ...options}}) => new Promise(done => {
  execFile(command, args, {...options, env: {...process.env, ...env}}, (error, out, err) =>
    done({error: error && {killed: error.killed, code: error.code, message: error.message}, out, err}));
}));
