// What the server answers when all is in use: made-up chats, routines and numbers in the shape it gives them.
const NOW = Date.now();
const [MINUTE, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];
const today = new Date(NOW).toLocaleDateString('en-CA');
const yesterday = new Date(NOW - DAY).toLocaleDateString('en-CA');
const GB = 1024 ** 3;

const chats = [
  {id: 'c1', agent: 'omp', title: 'Lead', folder: '/w/lead', at: NOW - 2 * MINUTE, live: 'busy', where: 'tab 1', block: 3, folderGone: false, area: 'Huskyline', last: 'Merge it and tell me when it is live'},
  {id: 'c2', agent: 'Claude', title: 'Booking screen on Android', folder: '/walnut/app', at: NOW - 3 * HOUR, live: 'idle', where: 'tab 2', block: 7, folderGone: false, area: 'Walnut', last: 'Does the picker close by itself?'},
  {id: 'c3', agent: 'Claude', title: 'Compare the hosting offers', folder: '/orb', at: NOW - 3 * DAY, live: null, folderGone: false, area: 'ORB', last: 'Put both in a table'},
  {id: 'c4', agent: 'Claude', title: 'Old import script', folder: '/walnut/gone', at: NOW - 30 * DAY, live: null, folderGone: true, area: 'Walnut'},
];
const copies = [
  {path: '/w/tasks/booking-fix', name: 'booking-fix', chats: ['c2'], branch: 'task/booking-fix', at: NOW - 9 * DAY, dirty: 0, live: 'main', onLive: true, notOnLive: [], settings: ['.env'], verdict: 'done', reasons: [], repo: '/walnut/walnut-app', area: 'Walnut', subject: 'Keep the time picker open'},
  {path: '/w/tasks/map-pins', name: 'map-pins', chats: [], branch: 'task/map-pins', at: NOW - 2 * DAY, dirty: 3, live: 'main', onLive: false, notOnLive: [], settings: [], verdict: 'unsaved', reasons: ['3 files not committed'], repo: '/walnut/walnut-api', area: 'Walnut'},
];

const midnight = new Date(NOW).setHours(0, 0, 0, 0);
/** Walnut's app has just gone out and is watched, its server is on the way, and ORB's fix waits for his yes. */
const train = {
  readAt: NOW, names: ['Walnut', 'ORB', 'Huskyline'], own: 'Huskyline', missing: [],
  running: [{project: 'Walnut', what: 'Website', where: 'production', step: 'Asking every address of the server', minutes: 21, usual: 28, brings: 'A refund shows at once in the booking'}],
  coming: [
    {id: 'need-1a', project: 'ORB', title: 'Gift cards can be sent on a chosen day', waits: 'waits for your yes', need: 'need-1a'},
    {id: 'Walnut:ios:1.6.1', project: 'Walnut', title: 'Version 1.6.1 for iPhone', waits: 'waits for Apple to review it, then it goes live by itself'},
    {id: 'p-1', project: 'Walnut', title: "Walnut's next version: A garden can have two owners", when: 'Sat, Dec 26 at the earliest', waits: 'waits for its last test on both phones'},
  ],
  entries: [
    {id: 'Walnut:a', project: 'Walnut', at: NOW - 20 * MINUTE, title: 'A note you type stays as you wrote it', more: 7, inner: 1, state: 'live', parts: [{name: 'App', at: NOW - 12 * MINUTE, state: 'live'}, {name: 'Website', at: NOW - 20 * MINUTE, state: 'live'}], watch: {state: 'watching', text: 'No new errors or crashes so far. Watched for 48 more min.', part: 'App'}},
    {id: 'Huskyline:a', project: 'Huskyline', at: NOW - 80 * MINUTE, title: 'A list of all you asked for, with how far each is', more: 12, inner: 30, state: 'live', parts: [{name: 'Huskyline', at: NOW - 80 * MINUTE, state: 'live'}]},
    {id: 'Walnut:jobs', project: 'Walnut', at: NOW - 100 * MINUTE, title: 'Only smaller things in Background jobs', more: 0, inner: 2, state: 'live', quiet: true, parts: [{name: 'Background jobs', at: NOW - 100 * MINUTE, state: 'live'}]},
    {id: 'Walnut:b', project: 'Walnut', at: midnight - 60 * MINUTE, title: 'Version 1.6.1: The place of your garden can be set on the map', more: 130, inner: 22, state: 'store', parts: [{name: 'iPhone app', at: midnight - 60 * MINUTE, state: 'store', version: '1.6.1'}, {name: 'Android app', at: midnight - 10 * MINUTE, state: 'live', version: '1.6.1'}]},
    {id: 'ORB:a', project: 'ORB', at: midnight - 11 * HOUR, title: 'Order emails show the size of every pot', more: 24, inner: 3, state: 'live', parts: [{name: 'Admin and portal', at: midnight - 11 * HOUR, state: 'live'}], watch: {state: 'fine', text: 'No new errors in the hour after.', part: 'Admin and portal'}},
    {id: 'Walnut:test:a', project: 'Walnut', at: midnight - 12 * HOUR, test: true, parts: [{name: 'Website'}]},
    {id: 'ORB:b', project: 'ORB', at: midnight - 13 * HOUR, title: 'Orders without an address are held back', more: 0, inner: 0, state: 'failed', parts: [{name: 'Rails', at: midnight - 13 * HOUR, state: 'failed'}]},
    {id: 'Walnut:c', project: 'Walnut', at: NOW - 15 * DAY, title: 'The map opens where you are', more: 3, inner: 4, state: 'back', parts: [{name: 'App', at: NOW - 15 * DAY, state: 'back'}]},
  ],
  projects: [
    {name: 'Walnut', parts: [{name: 'App', live: {at: NOW - 12 * MINUTE}}, {name: 'Website', live: {at: NOW - 20 * MINUTE}}], stores: [{name: 'App Store', version: '1.6.0'}, {name: 'Google Play', version: '1.6.1'}], path: {
      reach: 'The newest app update reaches iPhone version 1.6.1, Android version 1.6.1. 6 of 40 active people have such a version (iPhone 2 of 25, Android 4 of 15)',
      stores: [{place: 'App Store', state: 'done', text: '1.6.1 is out since Dec 25, 1:00 PM, for everybody'}, {place: 'Google Play', state: 'done', text: '1.6.1 is out since Dec 24. For which share of people is not known'}],
      minimum: [{phone: 'iPhone', is: 'not known', could: '1.6.1', older: 23, says: 'Better wait: 23 of 25 active people run something older and would see only the update screen'}, {phone: 'Android', is: '1.5.3', could: '1.6.1', older: 11, says: 'Better wait: 11 of 15 active people run something older and would see only the update screen'}],
    }},
    {name: 'ORB', parts: [{name: 'Admin and portal', live: {at: midnight - 11 * HOUR}}, {name: 'Plant catalog', problem: 'The repo could not be reached'}], stores: []},
  ],
};
const releaseOne = {
  id: 'Walnut:a',
  changed: [{title: 'New', list: ['A reminder can be set beside each line you type'], more: 0}, {title: 'Fixed', list: ['A note you type stays as you wrote it', 'A corrected note replaces the one saved before'], more: 4}, {title: 'Smaller things', inner: true, list: ['chore(review): typed notes'], more: 0}],
  parts: train.entries[0].parts, watch: train.entries[0].watch, requests: [{id: 'r-1a2b3c', title: 'Never change the words of a note'}],
  tests: [{ok: true, part: 'App', text: 'The whole test on an iPhone and an Android phone passed.'}, {ok: false, part: 'Website', text: 'Left out: the test server. Hotfix: typed notes.'}],
  old: 'It reaches phones with version 1.6.0 or newer from the store. Older ones stay as they are until they are updated there.',
  back: [{part: 'App', text: 'The update before it is published again, which takes as long as a release.'}, {part: 'Website', text: 'Vercel puts the version before it back within a minute.'}],
  links: [{text: 'Its errors', url: 'https://example.com/errors'}, {text: 'Code, App', url: 'https://example.com/code'}], refs: ['ota/production/1.6.0/2027-01-04-0900', 'api/prod/2027-01-04-0800'],
};
/** What was prepared for him: a call in nine minutes, a crash somebody is on, and a question. */
const ready = {
  items: [
    {key: 'call:1', kind: 'call', at: NOW + 9 * MINUTE, title: 'Weekly call with the shop', join: 'https://example.com/join', people: [{
      name: 'Dana Lee', who: 'Runs the pet shop in Fernhill, and tries the booking page', private: 2, last: {at: NOW - 2 * DAY, text: 'Dana Lee liked the new price list.', by: 'Dana Lee', url: 'https://example.com/m/2'},
      promised: [{at: NOW - 5 * DAY, text: 'Kim will send Dana Lee the export of her bookings.', by: 'Kim', mine: true, to: 'Dana Lee', url: 'https://example.com/m/3'}, {at: NOW - 4 * DAY, text: 'Dana Lee will name a second shop.', by: 'Dana Lee', to: 'Kim'}],
      asked: [{at: NOW - 3 * DAY, text: 'Dana Lee asked what it costs for a year.', by: 'Dana Lee', to: 'Kim'}],
    }]},
    {key: 'crash:WALNUT-APP-33', kind: 'crash', title: 'The app closed by itself', url: 'https://example.com/issue/33', cause: 'It came from a map that was gone already.', fix: 'An agent is on it', work: 'Fixing the crash on the map.', others: [{title: 'Map padding on a missing map', url: 'https://example.com/issue/34'}]},
    {key: 'question:need-1a:1', kind: 'question', need: 'need-1a', title: 'Print 100 or 500 cards?', recommended: '100', background: 'The printer waits for the number.'},
  ], less: [], notChecked: [],
};

/** One project the lead looks after alone, one that asks, and one where nothing goes out. */
const trustView = {
  projects: [
    {project: 'Walnut', level: 'trust', at: NOW - 3 * DAY, says: 'Walnut: I release by myself, in bundles, and tell you afterwards.'},
    {project: 'ORB', level: 'ask', at: 0, says: 'ORB: I ask you before anything goes live, and before staging. Last yes: Thu, payment links.'},
    {project: 'Bug hunt', level: 'prepare', at: 0, says: 'Bug hunt: I build and test, and nothing leaves this Mac.'},
  ],
  always: 'Always your yes first, everywhere: spending money, messages to people, changing or deleting user data, passwords and keys, and making something public.',
  alone: [{project: 'Walnut', text: 'A refund shows at once in the booking, and 25 more', at: NOW - 5 * HOUR}, {project: 'Walnut', text: 'An app update', at: NOW - 2 * DAY}],
  preferences: [{id: 'les-1', text: 'No notices between 10 in the evening and 9 in the morning, except when production is down.', at: NOW - DAY, words: ''}, {id: 'les-2', text: 'Short messages: one to four sentences.', at: NOW - 2 * DAY, words: ''}],
};

const DRAWING = '```mermaid\nflowchart TD\n  A[Walk] --> B[Is it quiet?]\n  B --> C[Shown on the map]\n```';
export const FAKE = {
  tabStarts: {step: 'done', tabs: {todos: null, needs: null, releases: null, memory: null, chats: null, agents: null, requests: null}},
  trustView,
  train, releaseOne, '/ready/list': ready, '/ready/seen': {}, '/ready/opened': {},
  work: {chats, copies, tasks: []},
  tasks: {},
  leads: {leads: [{id: 'main', name: 'Main', main: true, projects: [], notes: '', open: true, waits: 0}]},
  requests: {
    projects: [{name: 'Walnut', open: 6}, {name: 'ORB', open: 1}, {name: 'Personal', open: 0}, {name: 'Misc', open: 1}],
    open: [
      {id: 'r-000001', title: 'The map opens faster', project: 'Walnut', state: 'built', label: 'Being built', line: 'Built; the test on both phones comes next.', place: 1, at: NOW - 3 * HOUR, since: NOW - 3 * HOUR, urgent: true, later: false, unseen: false, over: false, words: [{at: NOW - 3 * HOUR, text: 'the map takes forever to open, any way we can speed that up?'}, {at: NOW - HOUR, text: 'still slow on my phone'}], steps: [{text: 'Finding out why the map opens slowly.', state: 'done', at: NOW - 2 * HOUR, work: 'w-000009'}, {text: 'Making the map open faster.', state: 'It runs the tests.', at: NOW - HOUR, work: 'w-000001'}]},
      {id: 'r-000002', title: 'Larger pictures on the visit page', project: 'Walnut', state: 'look', label: 'Ready to look at', line: 'The pictures fill the page now.', at: NOW - 5 * HOUR, since: NOW - 20 * MINUTE, urgent: false, later: false, unseen: true, over: true, words: [{at: NOW - 5 * HOUR, text: 'make the pictures bigger on the visit page'}], result: {text: 'The pictures fill the page now.', link: 'https://example.com', at: NOW - 20 * MINUTE}, steps: []},
      {id: 'r-000007', title: 'A map in winter colors', project: 'Walnut', state: 'checked', label: 'Out, switched off', line: 'It is switched on once you have seen the pictures.', place: 3, at: NOW - 9 * HOUR, since: NOW - 9 * HOUR, urgent: false, later: false, unseen: false, over: false, words: [{at: NOW - 9 * HOUR, text: 'the map in winter colors would be nice'}], steps: [],
        way: {key: 'off', label: 'Out, switched off', line: 'Out since 4:30 PM, but nobody can use it yet.', steps: [
          {place: 'Website', state: 'done', text: 'Out since 2:46 PM'}, {place: 'App, over the air', state: 'done', text: 'iPhone and Android since 4:30 PM, only for version 1.6.1'},
          {place: 'App Store', state: 'wait', text: '1.6.0 is out since Dec 20, 9:00 AM, for everybody. 1.6.1 waits for Apple to review it; uploaded Dec 24, 5:00 PM; sent in Dec 24, 6:00 PM'},
          {place: 'Google Play', state: 'done', text: '1.6.1 is out since Dec 24. For which share of people is not known'}, {place: 'Switch: winter map', state: 'off', text: 'Off for everybody'},
          {place: 'People who have it', state: 'done', text: '6 of the 40 active in the last 14 days: iPhone 2 of 25 and Android 4 of 15'}, {place: 'Oldest version let in', state: 'unknown', text: 'Not checked since 3:10 PM'},
        ]}},
      {id: 'r-000008', title: 'The price stands on the first page', project: 'Walnut', state: 'done', label: 'Live for some', live: true, line: '', at: NOW - 8 * HOUR, since: NOW - 2 * HOUR, urgent: false, later: false, unseen: true, over: true, words: [{at: NOW - 8 * HOUR, text: 'show the price first'}], steps: [], way: {key: 'some', label: 'Live for some', line: '6 of 40 active people have it: they need app version 1.6.1.', steps: [{place: 'App, over the air', state: 'done', text: 'iPhone and Android since 12:36 PM, only for version 1.6.1'}]}},
      {id: 'r-000009', title: 'A photo of each bed', project: 'Walnut', state: 'done', label: 'Not checked since 3:10 PM', line: '', at: NOW - 7 * HOUR, since: NOW - 3 * HOUR, urgent: false, later: false, unseen: true, over: true, words: [{at: NOW - 7 * HOUR, text: 'a photo of each bed'}], steps: [], way: {key: 'unknown', label: 'Not checked since 3:10 PM', line: 'It is out since 12:36 PM, but whether it is switched on was not checked.', steps: [{place: 'Switch: bed photo', state: 'unknown', text: 'Not checked since 3:10 PM'}]}},
      {id: 'r-000003', title: 'Reminders on weekends', project: 'Walnut', state: 'needs', label: 'Needs you', line: 'Should reminders for unpaid invoices go out on weekends too?', need: 'need-1a', place: 2, at: NOW - 6 * HOUR, since: NOW - 6 * HOUR, urgent: false, later: false, unseen: false, over: false, words: [{at: NOW - 6 * HOUR, text: 'people forget to pay, send a reminder'}], steps: []},
      {id: 'r-000004', title: 'Compare the two hosting offers', project: 'ORB', state: 'waiting', label: 'Waiting', line: 'It gets its turn after those above it.', place: 1, at: NOW - HOUR, since: NOW - HOUR, urgent: false, later: false, unseen: false, over: false, words: [{at: NOW - HOUR, text: 'which host is cheaper for us?'}], steps: []},
      {id: 'r-000005', title: 'A stand for the tablet', project: 'Misc', state: 'waiting', label: 'Waiting', line: 'Put off for later.', at: NOW - 2 * DAY, since: NOW - 2 * DAY, urgent: false, later: true, unseen: false, over: false, words: [{at: NOW - 2 * DAY, text: 'print me a stand some day'}], steps: []},
    ],
    done: [{id: 'r-000006', title: 'A refund shows at once', project: 'Walnut', state: 'done', label: 'Live for everyone', live: true, way: {key: 'everyone', label: 'Live for everyone', line: 'Since 9:12 AM.', steps: [{place: 'Website', state: 'done', text: 'Out since 9:12 AM'}]}, line: '', at: NOW - DAY, since: NOW - 4 * HOUR, urgent: false, later: false, unseen: false, over: true, words: [{at: NOW - DAY, text: 'a refund has to show right away'}], steps: []}],
    more: 0,
  },
  workView: {
    now: [
      {id: 'w-000001', project: 'Walnut', text: 'Making the map open faster.', state: '', since: NOW - 40 * MINUTE},
      ...Array.from({length: 9}, (_, i) => ({id: `w-00001${i}`, project: 'Huskyline', text: `Another piece of work, number ${i + 1}.`, state: '', since: NOW - 2 * HOUR})),
    ],
    waiting: [
      {id: 'w-000002', project: 'Walnut', text: 'Testing the booking screen on both phones.', state: 'Waits for room on the Mac: it needs about 22 GB of memory and 14 GB can be given out (34 GB free).', since: NOW - 5 * MINUTE},
      {id: 'w-000003', project: 'ORB', text: 'The new payment link.', state: 'On staging, waits for the next release.', since: NOW - 20 * HOUR},
    ],
    needsYou: [{id: 'need-1a', need: 'need-1a', project: 'Walnut', text: 'Print 100 or 500 cards?', state: 'A question for you.', since: NOW - HOUR}],
    done: [{id: 'w-000004', project: 'Huskyline', text: 'A memory for the lead chat.', state: 'It is merged and live.', since: NOW - 3 * HOUR}],
    todos: [{area: 'Walnut', open: 31}, {area: 'ORB', open: 12}], more: {done: 24}, lookedAt: NOW,
  },
  workOne: {id: 'w-000001', project: 'Walnut', what: 'Making the map open faster', state: 'running', agent: 'FastMap', branch: 'task/fast-map', done: {commits: ['a1b2c3d Draw only the pins in sight'], notCommitted: '2 files'}, orders: []},
  agents: {now: NOW, leadOpen: true, totals: [], agents: [
    {id: 'lead-1', kind: 'lead', plain: true, name: 'Lead chat', project: 'Other', state: 'working', doing: 'Reads what came back', lastAt: NOW - MINUTE},
    {id: 'agent-1', kind: 'agent', ref: 'FastMap', name: 'Fast map', project: 'Walnut', goal: 'Make the map open faster', state: 'working', doing: 'Measuring the map on an iPhone', model: 'Claude Opus', workedMs: 25 * MINUTE, tokens: 1_240_000, lastAt: NOW - MINUTE},
    {id: 'agent-2', kind: 'agent', ref: 'MapReview', name: 'Map review', project: 'Walnut', goal: 'Look for mistakes in the map', state: 'failed', doing: 'Its connection broke off', model: 'Gemini Pro', workedMs: 4 * MINUTE, tokens: 82_000, lastAt: NOW - 20 * MINUTE},
    {id: 'agent-3', kind: 'agent', ref: 'Hosting', name: 'Hosting', project: 'ORB', goal: 'Compare the hosting offers', state: 'finished', doing: 'Done', model: 'Grok', workedMs: 11 * MINUTE, tokens: 310_000, lastAt: NOW - 2 * HOUR},
  ]},
  agentView: {generation: 1, start: 0, total: 4, task: 'Make the map open faster', report: '', items: [{kind: 'said', text: 'What the first try was'}, {kind: 'did', text: 'Read map.js'}, {kind: 'said', text: 'The map is twice as fast.'}, {kind: 'did', text: 'Measured it on an iPhone'}]},
  brief: {madeAt: NOW, notChecked: [], sections: [
    {title: 'Needs you', items: [{text: 'Walnut: work never committed in a code copy', meta: 'map-pins (3 files, 2 days ago)', tone: 'bad', tab: 'copies'}], empty: 'Nothing is stuck.'},
    {title: 'Under way', items: [{text: 'Lead', meta: 'Working · Huskyline · omp · 2 min ago', tab: 'chats'}, {text: 'Booking screen on Android', meta: 'Open · Walnut · Claude · 3 h ago', tab: 'chats'}], empty: 'No task or chat was active in the last day.'},
    {title: 'Production problems', items: [{text: 'Walnut API: 2 new errors since yesterday', meta: 'PaymentTimeout, 14 people', tone: 'warn', url: 'https://example.com/issue/1', real: true}, {text: 'ORB: nothing new in errors', meta: 'In the last day'}], empty: 'No area is watched.'},
    {title: 'Waiting to ship', items: [{text: 'Walnut app: 2 changes since the last release', tone: 'warn'}], empty: 'No project has a branch to compare.'},
    {title: 'Merged, not live yet', items: [{text: 'Walnut API: 3 changes', meta: 'Faster map · Weekend reminders · Fewer mails'}], empty: 'Everything merged is live.'},
    {title: 'Tidy up when you have a minute', items: [{text: '3 code copies safe to remove', meta: 'booking-fix', tab: 'copies'}], empty: 'All tidy.'},
    {title: 'Shipped in the last 24 hours', items: [], empty: 'Nothing went out.'},
    {title: 'Your list', items: Array.from({length: 9}, (_, i) => ({text: `${i + 1}. A thing to do, number ${i + 1}`, meta: 'Walnut'})), empty: 'Your list is empty.'},
    {title: 'Model limits', items: [{text: 'kim@example.com: 38% of the week used', meta: 'Starts over in 3 days'}], empty: 'Unknown.'},
  ]},
  inbox: {
    lastSync: {at: 'Thu, Dec 24, 6:00 PM', time: NOW}, notChecked: [], catchingUp: [], notOpened: [], leftOut: [{source: 'Gmail', messagesToday: 2, why: 'They looked private'}], borrowed: [],
    today: [{id: 'meeting-1', what: 'Weekly call with the clinic', who: 'Dana', when: 'Fri, Dec 25, 10:00 AM', link: 'https://example.com/join'}],
    onYourLists: [], unsure: [{id: 'ask-1', what: 'Send the price list', who: 'Sam', from: 'Slack, Dec 23', priority: 'high', url: 'https://example.com/m/1'}], older: [], meetings: [], looksFinished: [], waiting: [], forProgram: [],
    pokes: [{id: 'poke-1', who: 'Vetlab', what: 'the API keys', quiet: '6 working days, since Dec 16'}],
    onNeedsList: 2,
    integrations: [{name: 'Vetlab', state: 'Waiting for the keys', next: 'them', asOf: 'Dec 16', lastContact: 'Dec 16', pokeDue: true}],
  },
  routines: {
    now: NOW, day: today, days: [today, yesterday], running: true, forYou: [], handled: [{text: 'Could not check ORB errors since Fri, Dec 25, 09:00 (offline)', who: 'It is looked at again once the Mac is online'}], settings: {quiet: {from: '22:00', to: '08:00'}, limit: 12, urgentAfter: 60}, wakesToday: 4, quietNow: false, heldChanges: ['A release finished'],
    routines: [
      {name: 'morning', at: ['09:00'], days: 'daily', check: ['needs', 'releases', 'inbox'], wake: 'always', task: 'Say what matters today', on: true, builtIn: true, next: NOW + 9 * HOUR, lastRun: {at: NOW - 15 * HOUR, ok: true, result: '3 things need Kim, nothing is broken', short: '3 things need Kim, nothing is broken'}},
      {name: 'watch', every: 30, days: 'daily', check: ['agents', 'machine'], wake: 'changes', task: '', on: true, builtIn: true, next: NOW + 12 * MINUTE, lastRun: {at: NOW - 18 * MINUTE, ok: false, result: 'An agent has been stuck for 40 minutes', short: 'An agent has been stuck for 40 minutes'}},
      {name: 'evening', at: ['18:00', '21:00'], days: ['mon', 'fri'], check: ['brief'], wake: 'never', task: '', on: false, builtIn: true, next: null, lastRun: null},
    ],
    reminders: [{id: 'r1', text: 'Call the printer company', at: NOW + 10 * HOUR, by: 'Lead'}],
    timeline: [
      {at: NOW - 18 * MINUTE, type: 'sent', routine: 'watch', wake: 'w1', text: 'An agent is stuck', reasons: ['Booking screen on Android: 40 minutes without a step'], read: true, did: {text: 'Asked it what it waits for.', calls: 3, dollars: 0.21}},
      ...Array.from({length: 5}, (_, i) => ({at: NOW - (48 + i * 30) * MINUTE, type: 'run', routine: 'watch', text: 'All fine', ok: true})),
      {at: NOW - 15 * HOUR, type: 'skipped', routine: 'evening', why: 'the Mac slept', text: ''},
    ],
  },
  mapStatus: {checkedAt: NOW - 20 * HOUR, next: NOW + 4 * HOUR, running: false, result: 'Two facts were brought up to date.', failed: null, forLead: [], waiting: [{project: 'Walnut', fact: 'The API moved', source: 'Lead'}], withheld: [], overdue: [], unpushed: [], nights: [{at: NOW - 20 * HOUR, result: 'Changed two facts.', cost: 0.12}]},
  machine: {
    at: NOW - MINUTE, stale: false, title: '1 thing for you', ncpu: 18, now: {cpuIdle: 61, available: 34, swapUsed: 20 * GB, diskFree: 318 * GB, load: 9.4, writeRate: 28 * 1024 ** 2, waiting: 0, pressure: 1},
    forYou: [{key: 'idle', text: 'iOS simulator iPhone 17 has been idle for 14 h (5.1 GB, started by Kim or unknown)', does: 'Nobody but you can say whether it is still needed.', stop: 'sim:E3E6'}],
    handled: [{text: 'Dev server (next dev) for ORB has been idle for 3 h with nobody connected', who: 'Ends by itself in 9 h if nobody uses it'}, {text: 'App update 1.6.0: tests, 17 of about 20 min, normal'}],
    uses: [['Simulator', 'Walnut', 14, 9.1, 40], ['node', 'Lead', 6, 3.2, 12], ['Tern', 'Kim', 1, 1.9, 8], ['next dev', 'ORB', 2, 1.1, 0], ['Safari', 'Kim', 9, 1, 2], ['postgres', 'Walnut', 8, 0.6, 1], ['redis-server', 'ORB', 1, 0.1, 0]].map(([name, owner, count, gb, cpu]) => ({name, owner, count, memory: gb * GB, cpu})),
    limits: [{name: 'Claude, 5 hours', used: 72, resetsAt: NOW + 2 * HOUR, perHour: 18, runsOutAt: NOW + 1.5 * HOUR}, {name: 'Claude, week', used: 38, resetsAt: NOW + 3 * DAY, perHour: null, runsOutAt: null}],
    history: Array.from({length: 288}, (_, i) => ({at: NOW - (288 - i) * 5 * MINUTE, cpuIdle: 60 + 30 * Math.sin(i / 20), available: 50 + 20 * Math.cos(i / 40), swapUsed: (12 + i / 40) * GB})),
    fsevents: [{at: NOW, pid: 1, memory: 0.4 * GB, ports: 812, suspended: [], count: {watching: 9}}],
    lately: [{at: NOW - 5 * HOUR, text: 'Less than 10% of the processor was idle for 20 minutes'}],
  },
  room: {fits: {heavy: 1, light: 74, simulator: 2}, why: ['1 more heavy task: 8 of 18 cores are idle'], queue: [{kind: 'release', what: 'App update 1.6.0', running: true}, {kind: 'tests', what: 'Booking tests', running: false}]},
  plansView: {
    verdict: {text: 'All fine. Grok starts over 3 PM, 40% would go unused.', tone: 'good'},
    useUp: {maker: 'Grok', until: '3 PM', label: 'Use up Grok before 3 PM'},
    unused: 'Went unused this past week: Claude (Personal) 40%, Grok (ORB) 8%.',
    makers: [
      {name: 'Claude', using: ['Making the map open faster', 'Tidying the docs', 'Checking the release'], accounts: [
        {who: 'ORB', left: 72, state: 'lasts until it starts over', tone: 'good', startsOver: 'Wed 7 AM', unused: 55},
        {who: 'Personal', left: 96, state: 'lasts until it starts over', tone: 'good', startsOver: 'tomorrow 9 AM', unused: 27, resets: '3 spare refills, saved for a busy week (until Mar 8)'},
      ]},
      {name: 'Gemini', using: [], accounts: [{left: 47, state: "runs out Wed 7:52 PM at tonight's pace", tone: 'warn', startsOver: 'Jan 1', unused: 0}]},
      {name: 'Grok', using: [], accounts: [{left: 40, state: 'lasts until it starts over', tone: 'good', startsOver: '3 PM', unused: 40}]},
    ],
  },
  nightView: {
    tonight: {night: '2026-12-25', proposed: 1, jobs: [
      {key: 'j1', text: 'Try why the map opens slowly, and make it faster on a branch.', project: 'Walnut', mac: 'heavy', plan: 'Claude', share: 6},
      {key: 'j2', text: 'Read the last reviews and list what people miss.', project: 'Walnut', mac: 'light', plan: 'Grok', share: 3},
    ]},
    results: [
      {id: 'w-000001', project: 'Walnut', what: 'Make the map open faster.', state: 'review', came: 'The map now opens in 2.6 seconds instead of 7.8.', details: 'Result: The map now opens in 2.6 seconds. Not merged yet.', branch: 'task/slow-map', link: 'https://example.com'},
      {id: 'w-000002', project: 'ORB', what: 'Tidy the docs.', state: 'done', came: 'Three out of date pages were rewritten.', details: 'They are live.', landed: 'Live'},
    ],
    running: 1,
  },
};

const person = {id: 'p-dana', kind: 'person', name: 'Dana Fischer', aka: ['Dana'], line: 'Runs the clinic in Elmsworth and tests every new screen first.', lastAt: NOW - DAY, open: 1, private: 1};
const fact = (id, days, text, more = {}) => ({id, at: NOW - days * DAY, until: null, learned: NOW - days * DAY, type: 'said', state: null, by: 'Dana', to: 'Kim', place: 'Slack', sure: true, doubt: null, text, url: `https://example.com/${id}`, projects: [], ended: null, then: null, before: [], private: null, ...more});

const topic = (id, name, line, more = {}) => ({id, kind: 'topic', name, aka: [], line, lastAt: NOW - DAY, open: 0, openFirst: null, private: 0, facts: 8, ...more});

const ideaCard = (id, title, more = {}) => ({id, title, brief: 'Shows which paths are quiet right now, for people with a shy dog.', projects: ['Walnut'], by: 'lead', size: 'small', step: 'One park, drawn by hand.', stage: 'talking', label: 'Being talked about', step_: 1, line: '', requests: [], unread: 0, waits: false, forYou: true, fits: [], against: false, stand: 'For', at: NOW - HOUR, made: NOW - DAY, ...more});
/** Ideas in every place they can stand. */
export const IDEAS = {
  projects: ['Walnut', 'ORB', 'Huskyline'],
  ideas: [
    ideaCard('i-000001', 'A map of quiet walks', {unread: 1, yours: true, answered: true, turn: 'The lead answered you', drawn: DRAWING, stand: 'Against'}),
    ideaCard('i-000002', 'Print the watering plan as a magnet for the fridge', {projects: ['Walnut', 'ORB'], against: true}),
    ideaCard('i-000003', 'gold edges', {brief: '', words: 'gold edges', by: 'owner', forYou: false, waits: true, projects: [], label: 'The lead is on it', turn: 'Your idea is being looked into'}),
    ideaCard('i-000004', 'Tick a list by voice', {forYou: false, stage: 'trying', label: 'Being built', turn: 'Being built: 2 of 5', step_: 3, line: 'The test on both phones comes next.', requests: [{id: 'r-000001', project: 'Walnut', label: 'Being built', line: 'The test on both phones comes next.'}]}),
    ideaCard('i-000005', 'Rate a visit', {forYou: false, stage: 'later', label: 'Later: when there are 100 gardens', projects: ['All']}),
    ideaCard('i-000006', 'A weekly mail', {forYou: false, stage: 'no', label: 'Not doing', line: 'Too many mails already'}),
  ],
  reasons: {yes: ['A quick win'], no: ['Too much work'], later: ['Too early for it']}, learned: {text: '- Small tries are welcome.', at: NOW - DAY},
};
export const IDEA = {
  ...IDEAS.ideas[0], cover: DRAWING, words: [], sections: [{key: 'why', title: 'Why', text: 'Ten people asked.'}, {key: 'how', title: 'How it would work', text: `A tap shows it.\n\n${DRAWING}`}],
  evidence: [{text: 'Ten messages since May', link: 'https://example.com'}], decided: [{text: 'Only parks.', words: 'just parks please', at: NOW - 2 * HOUR}], files: [], promise: 'People who walk twice a week, from 30% to 40%.',
  position: {stand: 'against', sure: 'fairly', says: 'Against, fairly sure', why: 'We would compete with every map there is.', against: 'Ten people asked.', change: 'A partner who has the numbers.'},
  his: {stand: 'for', says: 'For', words: 'I love it', at: NOW - HOUR}, apart: true, objections: [], links: [{id: 'i-000002', kind: 'strengthens', says: 'Strengthens', why: 'Both are for walkers.', title: 'Print the watering plan as a magnet for the fridge', stage: 'Being talked about'}], toCheck: [], choices: [],
  undo: 0, asked: 't-000002',
  fits: [{project: 'ORB', why: 'they have parks too.'}], joined: [], versions: [{n: 1, at: NOW - DAY}], seenAt: NOW - 3 * HOUR, changes: [{at: NOW - 2 * HOUR, by: 'lead', what: 'It has a drawing now.'}],
  talk: [{id: 't-000001', at: NOW - 4 * HOUR, by: 'owner', text: 'Would it work at night?'}, {id: 't-000002', at: NOW - 2 * HOUR, by: 'lead', text: 'Yes, with the street lights.', about: {section: 'how', label: 'How it would work'}}],
};

/** What only Kim's own pane may ask for, by its path. */
export const FAKE_OWNER = {
  // Set up long ago.
  '/owner/shows': {shows: []}, '/owner/show-judge': {id: ''}, '/owner/show-back': {id: ''}, '/owner/show-open': {open: true}, '/owner/show-look': {at: 'http://127.0.0.1:1/look/x/y'},
  '/owner/subjects': {subjects: []}, '/owner/subject-add': {id: 'subject:garden'}, '/owner/talk-list': {talks: []}, '/owner/talk-say': {id: ''}, '/owner/talk-seen': {id: ''},
  '/owner/talk': {id: 'request:r-000002', title: 'Larger pictures on the visit page', line: 'Being built', talk: [], earlier: 0, waits: false, held: false, seenAt: 0, stands: '', decided: [], open: []},
  '/first/view': {step: 'done', busy: null, work: [], offers: [], screens: []},
  '/owner/sources': {sources: [
    {key: 'mail:kim@walnut.example', kind: 'mail', name: 'Mail', who: 'kim@walnut.example', project: 'Walnut', on: true, okAt: NOW - 12 * MINUTE, late: false},
    {key: 'slack:ORB', kind: 'slack', name: 'Slack', who: 'ORB', project: 'ORB', on: false, okAt: NOW - DAY, late: false},
    {key: 'chats', kind: 'chats', name: 'Your chats', who: 'what you write to your agents', on: true, okAt: null, late: false},
    {key: 'code', kind: 'code', name: 'Code', who: 'Walnut, ORB', on: true, fixed: true, okAt: null, late: false},
  ]},
  '/ideas/seen': {id: 'i-000001', was: NOW - 3 * HOUR}, '/ideas/say': {id: 'i-000001'}, '/ideas/love': {id: 'i-000001'}, '/ideas/stop': {id: 'i-000001'}, '/ideas/spark': {id: 'i-000002', title: 'Print the watering plan as a magnet for the fridge'}, '/ideas/add': {id: 'i-000007'}, '/ideas/yes': {id: 'i-000001', undo: 55_000, covers: 'A first small try. To build and try, nothing more.'}, '/ideas/undo': {id: 'i-000001'}, '/ideas/reason': {id: 'i-000001'}, '/ideas/projects': {id: 'i-000001'}, '/ideas/later': {id: 'i-000001'},
  '/requests/top': {id: 'r-000004', note: 'The lead gives it out next.', before: {}}, '/requests/seen': {id: 'r-000002'}, '/requests/add': {id: 'r-000007', told: true}, '/requests/back': {id: 'r-000002', note: 'The lead takes it up again with this.'}, '/requests/project': {id: 'r-000005', project: 'ORB'}, '/requests/restore': {id: 'r-000004'}, '/requests/urgent': {id: 'r-000004', note: 'The lead gives it out next.', before: {}},
  '/owner/state': {asks: [], seen: {at: NOW - 6 * HOUR, problems: []}},
  '/owner/search': {
    areas: ['Walnut', 'ORB'], needs: [], work: [{id: 'w-000001', project: 'Walnut', text: 'Making the map open faster.', state: '', since: NOW}],
    todos: [{area: 'Walnut', number: 2, text: 'Check Android'}], chats: [{id: 'c2', title: 'Booking screen on Android', agent: 'Claude', at: NOW - 3 * HOUR}],
    memory: {pages: [person], facts: [fact('f1', 1, 'The map is slow on her old Android phone.')], hits: [{kind: 'report', at: NOW - 9 * DAY, where: 'MapSpeed.md', text: 'Fixed in 1.5.2: only the pins in sight are drawn.'}], nothing: false},
  },
  '/owner/memory-list': {pages: [person, {...person, id: 'p-sam', name: 'Sam Ortiz', aka: [], line: 'Sells the integrations at Vetlab.', open: 0}]},
  '/owner/memory-page': {id: 'p-dana', kind: 'person', name: 'Dana Fischer', aka: ['Dana'], who: 'Vet, owner of the clinic in Elmsworth.', now: 'She waits for the new map and has 14 vets on Walnut.', more: [], total: 5, months: [], places: [], goesWith: [],
    open: [fact('f2', 2, 'Send her the price list.')], over: [fact('f3', 60, 'She had 9 vets.', {ended: 'changed', then: 'She has 14 vets.'})],
    facts: [fact('f1', 0, 'The map is slow on her old Android phone.'), fact('f4', 40, null, {by: null, to: null, url: null, private: 'health'}), fact('f5', 41, 'She wants to move the clinic.', {sure: false, doubt: 'two sources disagree'})]},
  '/owner/memory-topics': {
    projects: [
      {name: 'Walnut', id: 'p-walnut', groups: [
        {name: 'Places and map', pages: [topic('t-map', 'The map', 'It opens in 2.6 seconds since Tuesday.', {open: 2, openFirst: 'You want to see it on an old phone'}), topic('t-parks', 'Dog parks', '412 parks from the city, checked by hand.')], smaller: [topic('t-tides', 'Tide times', '')]},
        {name: 'Services it runs on', pages: [topic('t-pay', 'Payments', 'Both projects are paid through it.')], smaller: []},
      ]},
      {name: 'ORB', id: null, groups: [{name: 'Payments', pages: [topic('t-pay', 'Payments', 'Both projects are paid through it.')], smaller: []}]},
    ],
    groups: [{name: 'Walnut', groups: ['Places and map', 'Pets and care', 'Services it runs on']}, {name: 'ORB', groups: ['Payments', 'Shipping']}],
    joined: [{id: 7, at: NOW - 2 * DAY, name: 'Map screen', into: {id: 't-map', name: 'The map'}, byOwner: false}],
  },
  '/owner/memory-move': {}, '/owner/memory-split': {},
  '/owner/memory-reveal': {id: 'f4', text: 'She is away for an operation in Elmsworth.', by: 'Dana', to: 'Kim', url: null},
  '/owner/decisions': {decisions: [{id: 'd1', date: today, project: 'Walnut', title: 'Reminders wait until Monday', what: 'No reminder goes out on a weekend.', why: 'Clinics are closed.'}, {id: 'd2', date: yesterday, project: 'Walnut', title: 'Reminders go out daily', what: 'Every day at nine.', why: '', replacedBy: 'd1'}]},
};

/** Something to look at, on Today and at a request. */
export const SHOWS = {shows: [{id: 'show-0000000a', title: 'Booking a visit on a small phone, before and after', at: NOW - HOUR, project: 'Walnut', request: 'r-000002', files: [{kind: 'film', file: '/nowhere/1.mp4', name: '1.mp4', label: 'Before', seconds: 75}, {kind: 'picture', file: '/nowhere/2.png', name: '2.png', label: 'After'}]}]};

// The ideas are made after what they stand in.
Object.assign(FAKE, {ideas: IDEAS, ideaOne: IDEA});
