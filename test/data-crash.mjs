import './setup.mjs';
// Run by data-change.test.mjs: applies a plan on the test's own database and dies at the named step, as in a power cut.
import {createDataChanges} from '../src/data-change.mjs';

const {folder, uris, at, request} = JSON.parse(process.env.DATA_CRASH);
const changes = createDataChanges({folder, logins: {open: async name => uris[name]}, step: name => name === at && process.kill(process.pid, 'SIGKILL')});
await changes.apply(request);
