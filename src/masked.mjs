// `ps -axo pid,command | node masked.mjs`: the same text with anything that looks like a password or key hidden.
import {text} from 'node:stream/consumers';
import {mask} from './mask.mjs';

process.stdout.write(mask(await text(process.stdin)));
