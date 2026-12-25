# iPhone: the rename field lies under the Dynamic Island

**Versions:** Tern 1.0.1 and 1.0.3, read in the source. **State:** [tern#656](https://github.com/stencil-hq/tern/issues/656), open. Somebody else reported it, and
it was reproduced there. We only add the cause.

## Cause (from the source, not run)

Renaming a tab places the field by the desktop's tab button, which a phone does not show. 1.0.1 then puts it at the very top. 1.0.3 falls back to a fixed
place 56 points down (`open_rename` in `app/tern/src/view/menus.rs`), which leaves out the safe area. The session rename field hangs from the phone's top bar and should be
clear of it.

## Workaround

On the Mac; the phone follows:

```sh
tern rename tab BLOCK "Name"
tern rename SESSION "Name"
```
