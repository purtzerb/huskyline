/**
 * Slack's Socket Mode: Slack tells this Mac about a message the moment it is posted, over a connection that goes out from
 * here, so nothing on the Mac can be reached from outside. The app token can open this connection and nothing else.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Slack greets at once; a connection that stays silent this long is no use. */
const GREETING = 15 * SECOND;
/** For what only a person can put right, such as a missing token. */
const RARELY = 5 * MINUTE;
const LOOK_EVERY = 15 * SECOND;
/** A longer silence of our own clock means that the Mac slept, and then the old connection is dead without saying so. */
const SLEPT = MINUTE;

export const NO_TOKEN = 'Huskyline has no app token';
const HOPELESS = {
  invalid_auth: 'Slack refuses the app token', not_authed: 'Slack refuses the app token', token_revoked: 'the app token was revoked', token_expired: 'the app token has expired',
  not_allowed_token_type: 'that is not an app token', missing_scope: 'the app token lacks connections:write', no_permission: 'the app token lacks connections:write',
};

/** Asks Slack for the address of a new connection. It works once, and only for a short time. */
export const askForAddress = async (token, fetching = fetch) => {
  const res = await fetching('https://slack.com/api/apps.connections.open', {method: 'POST', headers: {authorization: `Bearer ${token}`}, body: new URLSearchParams(), signal: AbortSignal.timeout(30 * SECOND)});
  const {ok, url, error} = await res.json();
  if (!ok) throw Object.assign(new Error(HOPELESS[error] ?? `Slack: ${error}`), {rarely: Boolean(HOPELESS[error])});
  return {url, scopes: res.headers.get('x-oauth-scopes')?.split(',').map(s => s.trim()).filter(Boolean)};
};

/**
 * Keeps one connection open. `token` gives the app token or null; `onEvent` gets every event, already answered; `onState`
 * hears {up: true} for each new connection, as something may have been missed before it, and {up: false, why, rarely} when there
 * is none, `rarely` when trying again will not help.
 */
export const openPush = ({token, onEvent, onState, fetching = fetch, Socket = globalThis.WebSocket, now = Date.now, shortest = SECOND, lookEvery = LOOK_EVERY}) => {
  let current = null;
  let greeted = null;
  let opening = null;
  let retry = null;
  let failures = 0;
  let stopped = false;
  let looked = now();

  /** Settles once Slack has said hello, or cannot be reached. */
  const connect = async () => {
    const held = await token();
    if (!held) throw Object.assign(new Error(NO_TOKEN), {rarely: true});
    const {url} = await askForAddress(held, fetching);
    return new Promise((done, fail) => {
      const socket = new Socket(url);
      const late = setTimeout(() => {
        fail(new Error('Slack did not answer'));
        socket.close();
      }, GREETING);
      socket.onerror = () => {};
      socket.onclose = () => {
        clearTimeout(late);
        fail(new Error('Slack closed the connection'));
        if (socket === current) lost('Slack closed the connection');
      };
      socket.onmessage = ({data}) => {
        let given;
        try {
          given = JSON.parse(data);
        } catch {
          return;
        }
        // Slack sends again what is not answered within three seconds, so this comes before anything is done with it.
        if (given.envelope_id) socket.send(JSON.stringify({envelope_id: given.envelope_id}));
        if (given.type === 'hello') {
          clearTimeout(late);
          done(socket);
        } else if (given.type === 'disconnect') {
          // The old connection goes on until the new one is there.
          if (given.reason !== 'link_disabled') return void (socket === current && renew());
          const off = Object.assign(new Error('Socket Mode is switched off in the Slack app'), {rarely: true});
          fail(off);
          if (socket === current) lost(off.message, RARELY);
          socket.close();
        } else if (given.type === 'events_api' && given.payload?.event) onEvent(given.payload.event);
      };
    });
  };

  const later = wait => {
    clearTimeout(retry);
    if (!stopped) retry = setTimeout(renew, wait);
  };
  const lost = (why, wait = shortest) => {
    current = null;
    if (stopped) return;
    onState({up: false, why, rarely: wait === RARELY});
    later(wait);
  };
  const renew = () => (opening ??= connect().then(
    socket => {
      const old = current;
      current = socket;
      greeted = now();
      old?.close();
      if (stopped) return socket.close();
      failures = 0;
      clearTimeout(retry);
      // It may have closed again right after its greeting.
      if (socket.readyState > 1) return lost('Slack closed the connection');
      onState({up: true});
    },
    error => {
      if (!current && !stopped) onState({up: false, why: error.message, rarely: Boolean(error.rarely)});
      later(error.rarely ? RARELY : Math.min(shortest * 2 ** failures++, MINUTE));
    },
  ).finally(() => (opening = null)));

  const again = () => {
    const old = current;
    current = null;
    old?.close();
    return renew();
  };
  const look = setInterval(() => {
    const gap = now() - looked;
    looked = now();
    if (gap > SLEPT) again();
  }, lookEvery);
  renew();
  return {
    /** Since when it brings everything that is posted; null when it may not, as right after sleep. */
    since: () => (current && now() - looked <= SLEPT ? greeted : null),
    /** Starts over, for a token that was just given or a connection that brings nothing. */
    again,
    stop: () => {
      stopped = true;
      clearTimeout(retry);
      clearInterval(look);
      current?.close();
    },
  };
};
