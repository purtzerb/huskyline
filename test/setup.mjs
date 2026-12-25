// First in every test: made-up settings, so that no test reads or needs those of whoever runs it.
import {readFileSync} from 'node:fs';

try {
  // The one thing that cannot be made up: where a MongoDB driver is installed. Without it those tests are skipped.
  process.env.HUSKYLINE_MONGODB_DRIVER ??= JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8')).data.driverIn;
} catch {} // Settings kept elsewhere, or without a database
process.env.HUSKYLINE_HOME = new URL('fixtures/home', import.meta.url).pathname;
delete process.env.HUSKYLINE_CONFIG;
// The numbers in the tests are those of the Mac the queue was made on.
process.env.HUSKYLINE_MAC = '128x18';
