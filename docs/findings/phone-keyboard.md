# iPhone: the keyboard closes right after a tap

**Versions:** Tern on the Mac 1.0.1 (5803524), Tern for iPhone (version not noted). Source read at `47310ef88`. **State:** reported as
[tern#817](https://github.com/stencil-hq/tern/issues/817), open. No fix from us.

## What you see

In a browser block, a tap in a text field opens the keyboard, and it closes at once. Nothing can be typed. The same page keeps its keyboard in Safari on
an iPhone simulator.

## Measured

The page wrote down its own events on the phone. Three taps gave the same pattern:

| ms after the tap | Event | Window has focus | Height |
|---|---|---|---|
| 0 | click | yes | 688 |
| 126 | resize: keyboard up | yes | 334 |
| 159 | window `blur` | **no** | 334 |
| 225 | window `focus` | yes | 334 |
| 323 | resize: keyboard gone | yes | 722, then 688 |

The text field stays the active element the whole time, and the page neither reloads nor redraws.

## Cause, partly found (from the source, not run)

- The `blur` is WebKit's inner view losing first responder. It is passed on to `WebView::resign_first_responder` (`lib/platform/src/ios/webview.rs:127`),
  which reports that focus was lost.
- The next `browser::sync` still wants the page focused (`app/tern/src/view/browser.rs:1214`) and calls `becomeFirstResponder` again
  (`lib/platform/src/ios/webview.rs:495`). That fits the `focus` 66 ms later, when the keyboard is already on its way down.
- **Not found:** what takes first responder away 33 ms after the resize. A breakpoint on `WebView::resign_first_responder` while tapping should name it.

Our first guess in the issue was wrong, and we said so there.

## Workaround

Offer ready-made answers to tap, and write longer ones in the chat, whose field works. Huskyline's Needs page does both.
