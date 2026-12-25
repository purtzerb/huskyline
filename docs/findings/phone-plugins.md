# iPhone: plugin commands do nothing, and sites want you to sign in again

**Versions:** Tern 1.0.1, source read at `47310ef88`. **State:** explained; both follow from how it is built.

## Plugin commands and buttons

A Tern plugin has two halves. The host half runs beside your shells, on the Mac. The window half runs in the window you look at. The iPhone app runs no window half,
so palette commands and buttons that need it do nothing there. Blocks drawn by the host half do appear.

**What helps:** draw what the phone needs in the host half, and give a web address for the rest. A web address opens in a browser block on the phone.

## Signed in on the Mac, signed out on the phone

A browser block on the phone is a web view **of the phone**. Only addresses on the Mac's localhost are carried over to the Mac, so cookies and sign-ins for other sites are
the phone's own. Sign in there once. This is our reading and our experience; we did not look for a setting that shares them.
