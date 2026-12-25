# iPhone: a page on the Mac's localhost answers 403

**Versions:** seen with Tern 1.0.1; 1.0.3 and `47310ef88` read in the source. **State:** proven, fixed on our side, not reported.

## What you see

On the phone, a browser block opens the Mac's `http://localhost:4737`. Simple servers answer. One that checks `Host` or `Origin` against its own port refuses.

## Cause

Tern carries the phone's request to the Mac, which is what makes this work without opening a port. The phone's web view loads from a port on the phone, though, and
the request arrives as it was: `Host: 127.0.0.1:<some other port>`. `serve_forward` in `app/tern/src/daemon/remote/origin.rs` passes the head on, apart from its
own cookie.

## Reproduce

1. On the Mac, start a server on port 4000 that prints the `Host` header.
2. On the phone, open a browser block on that Mac at `http://localhost:4000`.

You would expect `localhost:4000`; you see another port.

## Fix on our side

Accept a loopback host on any port, and require that `Origin`, when there is one, equals `Host`:

```js
const LOCAL_HOST = /^(?:127\.0\.0\.1|localhost):\d+$/;
const trusted = req =>
  LOCAL_HOST.test(req.headers.host ?? '') && (!req.headers.origin || req.headers.origin === `http://${req.headers.host}`);
```

A page from elsewhere still cannot get in, and DNS rebinding does not help it, because the host has to be a loopback name.
