# Resource Guard

A headless Omarchy shell plugin (`kinds: ["service"]`). It has no bar widget,
panel or overlay. Every 30 seconds it reads disk, memory and CPU use, and sends
a notification when one of them reaches a level.

| Level | Threshold | Urgency | Disk | Memory | CPU |
|---|---|---|---|---|---|
| Warning | 90% | normal | Disk almost full | Memory almost full | CPU busy |
| Critical | 95% | critical | Disk nearly full | Memory nearly full | CPU very busy |
| Emergency | 99% | critical | Disk full | Memory full | CPU maxed out |

- **Disk:** the root (`/`) and home (`$HOME`) filesystems, as `df` reports them.
  Btrfs subvolumes share one device, so they produce one warning.
- **Memory:** the share of RAM in use, from `MemAvailable` in `/proc/meminfo`.
  Memory that the kernel can reclaim counts as free.
- **CPU:** the busy share of CPU time, averaged over the last two minutes (four
  samples). A burst of a minute or so does not trigger it, but a load that
  holds for the whole two minutes does.
- Each metric notifies once per level. It drops back to a lower level only
  when it reaches that level's re-arm line or below: 85% for warning, 90% for
  critical and 94% for emergency. Reaching 99% notifies once, not three times.
- Levels are saved in the shell's persistent state, so a shell restart does
  not repeat a notification the user has already seen.

The thresholds, re-arm lines and CPU window are constants at the top of
`GuardModel.js`.

## Installation

On an Omarchy desktop, with the plugin in a public git repository:

```
omarchy plugin add <repository-url> --enable
```

Without `--enable`, the command asks whether to turn the plugin on. Read the
code before enabling it: plugins run unsandboxed with your user's permissions.

## Removal

```
omarchy plugin remove io.github.youssofashraf.resource-guard
```

This turns the plugin off and removes its files.

## Permissions and data

- No network access.
- Every 30 seconds it reads `/proc/stat`, the `MemTotal` and `MemAvailable`
  lines of `/proc/meminfo`, and runs `df --output=source,target,pcent` on `/`
  and `$HOME`.
- Sends notifications with `omarchy-notification-send`.
- Saves one value, the notification level of each metric, in the shell's
  persistent state. It also keeps the last CPU reading and the recent CPU
  history in memory only.
- Does not change system or user configuration.

## External dependencies

- `sh`, `head`, `grep` and `df` (GNU coreutils), to read the sample.
- `/proc/stat` and `/proc/meminfo` (Linux kernel), for CPU and memory.
- `omarchy-notification-send`, to show the notifications.
- The Omarchy shell (Quickshell), to run the service.

## License

See [LICENSE](LICENSE).

## Files

- `manifest.json`: plugin id `io.github.youssofashraf.resource-guard`, one `service` entry point.
- `Service.qml`: the 30-second timer, the sample, and the notification queue.
- `GuardModel.js`: the pure logic (parsing, levels, re-arming, text). Kept
  apart so it can be tested without the shell.
- `test/guard-model.test.js`: unit tests for `GuardModel.js`.

## Checks

```
omarchy plugin validate .
node --test test/
```

## Status

- `GuardModel.js` is tested with node (29 tests). Two tests read the real
  `/proc/stat` and `/proc/meminfo` when they are available.
- `manifest.json` passes `omarchy plugin validate`.
- `Service.qml` has **not been run** in a live Omarchy shell. Before relying on
  it, check that a warning appears for each resource, that the CPU warning does
  not fire during a short build, and that a notification does not repeat after
  the shell restarts.
- Notification text is plain English. Omarchy's own messages go through
  `omarchy-i18n`, which this plugin does not use yet.
