import {NotConnected} from './claude.mjs';
import {run} from './util.mjs';

/**
 * The calendars that this Mac already shows, whatever account they come from, through macOS itself. macOS asks the person once,
 * and for calendars only. Nothing is written: the script below has no call that could.
 */

export const CALENDAR_STEPS = ['Open System Settings, Privacy & Security, Calendars.', 'Give Tern "Full Access". Your calendars are only ever read.'];

/** Runs inside `osascript`. Prints the state of the permission, or the events in the shape Google gives them. */
const SCRIPT = String.raw`
ObjC.import('EventKit');
function run([what, from, to]) {
  const store = $.EKEventStore.alloc.init;
  const state = () => Number($.EKEventStore.authorizationStatusForEntityType($.EKEntityTypeEvent));
  if (what === 'ask' && state() === 0) {
    let answered = false;
    store.requestFullAccessToEventsWithCompletion(() => { answered = true; });
    for (const end = Date.now() + 120000; !answered && Date.now() < end;) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.2));
  }
  if (what !== 'events' || state() !== 3) return JSON.stringify({state: state()});
  const text = v => (v && !v.isNil() ? ObjC.unwrap(v) : undefined);
  const date = d => $.NSDate.dateWithTimeIntervalSince1970(Number(d) / 1000);
  const day = d => { const x = new Date(d.timeIntervalSince1970 * 1000); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
  const STATUS = {1: 'needsAction', 2: 'accepted', 3: 'declined', 4: 'tentative'};
  const person = p => ({email: (text(p.URL.absoluteString) || '').replace(/^mailto:/i, '') || undefined, displayName: text(p.name), self: Boolean(p.isCurrentUser), responseStatus: STATUS[Number(p.participantStatus)]});
  // Holidays somebody subscribed to (3) and birthdays (4) are nobody's meetings.
  const calendars = ObjC.unwrap(store.calendarsForEntityType($.EKEntityTypeEvent)).filter(c => ![3, 4].includes(Number(c.type)));
  const found = calendars.length ? ObjC.unwrap(store.eventsMatchingPredicate(store.predicateForEventsWithStartDateEndDateCalendars(date(from), date(to), $(calendars)))) || [] : [];
  return JSON.stringify({state: 3, calendars: calendars.length, events: found.map(e => {
    const when = d => (e.isAllDay ? {date: day(d)} : {dateTime: new Date(d.timeIntervalSince1970 * 1000).toISOString(), timeZone: e.timeZone && !e.timeZone.isNil() ? text(e.timeZone.name) : undefined});
    const start = when(e.startDate);
    return {
      id: text(e.eventIdentifier) + '|' + (start.date || start.dateTime), summary: text(e.title), description: text(e.notes), location: text(e.location), status: Number(e.status) === 3 ? 'cancelled' : 'confirmed',
      start, end: when(e.endDate), organizer: e.organizer && !e.organizer.isNil() ? person(e.organizer) : undefined,
      attendees: e.attendees && !e.attendees.isNil() ? ObjC.unwrap(e.attendees).map(person) : undefined,
    };
  })});
}`;

const ask = async (args, {start = run, timeout = 60_000} = {}) => JSON.parse(await start('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT, ...args.map(String)], {timeout, maxBuffer: 64 * 1024 * 1024}));

/** "open", "refused", or "not asked": looking does not make macOS ask. */
export const calendarAccess = async options => {
  const {state} = await ask(['look'], options);
  return state === 3 ? 'open' : state === 0 ? 'not asked' : 'refused';
};
/** Makes macOS ask, which only the person can answer. */
export const askForCalendar = async options => ((await ask(['ask'], {...options, timeout: 130_000})).state === 3 ? 'open' : 'refused');

export const appleCalendarRoute = (options = {}) => ({
  events: async (from, to) => {
    const {state, events} = await ask(['events', from, to], options);
    if (state !== 3) throw new NotConnected('macOS does not let Huskyline read the calendars yet', CALENDAR_STEPS);
    return events;
  },
});
