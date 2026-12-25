# `fseventsd` holds tens of gigabytes

**Where:** one Mac with 128 GB of memory and many agents, December 2026. **State:** the growth and what the restart did are proven. The cause is a guess.

`fseventsd` is macOS's own service that tells programs which files changed. Watchman, Metro, editors and coding agents all ask it.

## Measured on Dec 24, 2026

| Time | Memory (`phys_footprint`, as `top` shows it) |
|---|---|
| 13:10 | 40 GB |
| 14:46 | 45 GB |
| 16:46 | 56 GB |
| 18:47 | 60 GB |
| 20:49 | 62 GB |
| 22:00, just restarted | under 3 MB, 35 ports |
| 22:34 | under 5 MB, 361 ports |

At about 41 GB it had 561 ports. `ps` does not show the size, as it leaves out what is compressed or swapped.

## Cause: a guess

It seems to keep something for every watch ever made, and agents make and drop many: each copy of the code, each test run, each dev server. We could not tie the
growth to one program. Without administrator rights nothing shows which listener an event goes to, and we found none that had stopped reading.

## The restart is not harmless

`sudo killall fseventsd` gives the memory back, and macOS starts a new one at once. When we did it with agents and a release running, this followed (seen once):

1. The new `fseventsd` took about three minutes to answer.
2. The network service `configd` hung on it. After 60 seconds macOS ended `configd`.
3. macOS then treated everybody as logged out and **unmounted every disk image**, among them the RAM disks of a running release's tests.

## If you do it

- By hand, and only when nothing runs: no release, build, test suite or simulator. Save your work first.
- Wait two minutes. Then check with `mount` whether your disk images are still there; `diskutil mount <name>` brings one back.
- Restarting the Mac gives the memory back too, and it ends everything in an orderly way.

Huskyline shows the size. It restarts `fseventsd` only with `features.fsevents`, which is off, and never asks for your password: without the `sudo` rule below the restart
fails, and the lead hears about it.

Whoever wants the restart to run without a password needs exactly this line, made with `sudo visudo -f /etc/sudoers.d/fseventsd`, with their own user name:

```
kim ALL=(root) NOPASSWD: /usr/bin/killall fseventsd
```

It allows this one command and no other. It also lets **every program running as that user**, agents included, run it at any moment, with all of the above. To take it back:
`sudo rm /etc/sudoers.d/fseventsd`.
