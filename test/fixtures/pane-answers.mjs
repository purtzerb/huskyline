// What the server answers when all is in use: made-up chats, routines and numbers in the shape it gives them.
const NOW = Date.now();
const [MINUTE, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];
const today = new Date(NOW).toLocaleDateString('en-CA');
const yesterday = new Date(NOW - DAY).toLocaleDateString('en-CA');
const GB = 1024 ** 3;

const chats = [
  {id: 'c1', agent: 'omp', title: 'Lead', folder: '/w/lead', at: NOW - 2 * MINUTE, live: 'busy', where: 'tab 1', block: 3, folderGone: false, area: 'Huskyline', last: 'Merge it and tell me when it is live'},
  {id: 'c2', agent: 'Claude', title: 'Booking screen on Android', folder: '/f/app', at: NOW - 3 * HOUR, live: 'idle', where: 'tab 2', block: 7, folderGone: false, area: 'Walnut', last: 'Does the picker close by itself?'},
  {id: 'c3', agent: 'Claude', title: 'Compare the hosting offers', folder: '/m', at: NOW - 3 * DAY, live: null, folderGone: false, area: 'ORB', last: 'Put both in a table'},
  {id: 'c4', agent: 'Claude', title: 'Old import script', folder: '/f/gone', at: NOW - 30 * DAY, live: null, folderGone: true, area: 'Walnut'},
];
const copies = [
  {path: '/w/tasks/booking-fix', name: 'booking-fix', chats: ['c2'], branch: 'task/booking-fix', at: NOW - 9 * DAY, dirty: 0, live: 'main', onLive: true, notOnLive: [], settings: ['.env'], verdict: 'done', reasons: [], repo: '/f/walnut-app', area: 'Walnut', subject: 'Keep the time picker open'},
  {path: '/w/tasks/map-pins', name: 'map-pins', chats: [], branch: 'task/map-pins', at: NOW - 2 * DAY, dirty: 3, live: 'main', onLive: false, notOnLive: [], settings: [], verdict: 'unsaved', reasons: ['3 files not committed'], repo: '/f/walnut-api', area: 'Walnut'},
];

export const FAKE = {
  work: {chats, copies, tasks: []},
  tasks: {},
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
  brief: {madeAt: NOW, notChecked: [], sections: [
    {title: 'Needs you', items: [{text: 'Walnut: work never committed in a code copy', meta: 'map-pins (3 files, 2 days ago)', tone: 'bad', tab: 'copies'}], empty: 'Nothing is stuck.'},
    {title: 'Under way', items: [{text: 'Lead', meta: 'Working · Huskyline · omp · 2 min ago', tab: 'chats'}, {text: 'Booking screen on Android', meta: 'Open · Walnut · Claude · 3 h ago', tab: 'chats'}], empty: 'No task or chat was active in the last day.'},
    {title: 'Production problems', items: [{text: 'Walnut API: 2 new errors since yesterday', meta: 'PaymentTimeout, 14 people', tone: 'warn', url: 'https://example.com/issue/1'}], empty: 'No area is watched.'},
    {title: 'Shipped in the last 24 hours', items: [], empty: 'Nothing went out.'},
    {title: 'Your list', items: Array.from({length: 9}, (_, i) => ({text: `${i + 1}. A thing to do, number ${i + 1}`, meta: 'Walnut'})), empty: 'Your list is empty.'},
    {title: 'Model limits', items: [{text: 'kim@example.com: 38% of the week used', meta: 'Starts over in 3 days'}], empty: 'Unknown.'},
  ]},
  inbox: {
    lastSync: {at: 'Thu, Dec 24, 6:00 PM PST', time: NOW}, notChecked: [], catchingUp: [], notOpened: [], leftOut: [{source: 'Gmail', messagesToday: 2, why: 'They looked private'}], borrowed: [],
    today: [{id: 'meeting-1', what: 'Weekly call with the clinic', who: 'Dana', when: 'Fri, Dec 25, 10:00 AM', link: 'https://example.com/join'}],
    onYourLists: [], unsure: [{id: 'ask-1', what: 'Send the price list', who: 'Sam', from: 'Slack, Dec 23', priority: 'high', url: 'https://example.com/m/1'}], older: [], meetings: [], looksFinished: [], waiting: [], forProgram: [],
    pokes: [{id: 'poke-1', who: 'Vetlab', what: 'the API keys', quiet: '6 working days, since Dec 16'}],
    onNeedsList: 2,
    integrations: [{name: 'Vetlab', state: 'Waiting for the keys', next: 'them', asOf: 'Dec 16', lastContact: 'Dec 16', pokeDue: true}],
  },
  routines: {
    now: NOW, day: today, days: [today, yesterday], problems: [], settings: {quiet: {from: '22:00', to: '08:00'}, limit: 12, urgentAfter: 60}, wakesToday: 4, quietNow: false, heldChanges: ['A release finished'],
    routines: [
      {name: 'morning', at: ['09:00'], days: 'daily', check: ['needs', 'releases', 'inbox'], wake: 'always', task: 'Say what matters today', on: true, builtIn: true, next: NOW + 9 * HOUR, lastRun: {at: NOW - 15 * HOUR, ok: true, result: '3 things need Kim, nothing is broken'}},
      {name: 'watch', every: 30, days: 'daily', check: ['agents', 'machine'], wake: 'changes', task: '', on: true, builtIn: true, next: NOW + 12 * MINUTE, lastRun: {at: NOW - 18 * MINUTE, ok: false, result: 'An agent has been stuck for 40 minutes'}},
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
    at: NOW - MINUTE, stale: false, healthy: false, ncpu: 18, now: {cpuIdle: 61, available: 34, swapUsed: 20 * GB, diskFree: 318 * GB, load: 9.4, writeRate: 28 * 1024 ** 2, waiting: 0, pressure: 1},
    findings: [{key: 'dev', text: 'Dev server (next dev) for ORB has been idle for 27 h with nobody connected', action: 'Ask the chat “Compare the hosting offers” to stop it', urgent: false}],
    uses: [['Simulator', 'Walnut', 14, 9.1, 40], ['node', 'Lead', 6, 3.2, 12], ['Tern', 'Kim', 1, 1.9, 8], ['next dev', 'ORB', 2, 1.1, 0], ['Safari', 'Kim', 9, 1, 2], ['postgres', 'Walnut', 8, 0.6, 1], ['redis-server', 'ORB', 1, 0.1, 0]].map(([name, owner, count, gb, cpu]) => ({name, owner, count, memory: gb * GB, cpu})),
    limits: [{name: 'Claude, 5 hours', used: 72, resetsAt: NOW + 2 * HOUR, perHour: 18, runsOutAt: NOW + 1.5 * HOUR}, {name: 'Claude, week', used: 38, resetsAt: NOW + 3 * DAY, perHour: null, runsOutAt: null}],
    history: Array.from({length: 288}, (_, i) => ({at: NOW - (288 - i) * 5 * MINUTE, cpuIdle: 60 + 30 * Math.sin(i / 20), available: 50 + 20 * Math.cos(i / 40), swapUsed: (12 + i / 40) * GB})),
    fsevents: [{at: NOW, pid: 1, memory: 0.4 * GB, ports: 812, suspended: [], count: {watching: 9}}],
    lately: [{at: NOW - 5 * HOUR, text: 'Less than 10% of the processor was idle for 20 minutes'}],
  },
  room: {fits: {heavy: 1, light: 74, simulator: 2}, why: ['1 more heavy task: 8 of 18 cores are idle'], queue: [{kind: 'release', what: 'App update 1.6.0', running: true}, {kind: 'tests', what: 'Booking tests', running: false}]},
};
