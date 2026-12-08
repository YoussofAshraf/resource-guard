# Disk Guard

A headless Omarchy shell plugin (`kinds: ["service"]`). It has no bar widget,
panel or overlay. Every 10 minutes it checks how full the root and home
filesystems are, and sends one notification when one crosses 90%.

- Warning at 90% (normal urgency), and a critical notification at 95% or above.
- Each filesystem is warned about once. It re-arms only after dropping to 85%
  or below, so a disk hovering near 90% does not keep notifying.
- The warned state is saved in the shell's persistent state, so a shell restart
  does not repeat a warning the user has already seen.
- Btrfs subvolumes (`/` and `/home`) share one device, so they produce one warning.

## Installation

On an Omarchy desktop, with the plugin in a public git repository:

```
omarchy plugin add <repository-url> --enable
```

Without `--enable`, the command asks whether to turn the plugin on. Read the
code before enabling it: plugins run unsandboxed with your user's permissions.

## Removal

```
omarchy plugin remove io.github.youssofashraf.disk-guard
```

This turns the plugin off and removes its files.

## Permissions and data

- No network access.
- Runs `df --output=source,target,pcent` on `/` and `$HOME`, every 10 minutes.
- Sends notifications with `omarchy-notification-send`.
- Saves one value, the list of warned devices, in the shell's persistent state.
- Does not change system or user configuration.

## External dependencies

- `df` (GNU coreutils), to read filesystem usage.
- `omarchy-notification-send`, to show the warning.
- The Omarchy shell (Quickshell), to run the service.

## License

See [LICENSE](LICENSE).

## Files

- `manifest.json`: plugin id `io.github.youssofashraf.disk-guard`, one `service` entry point.
- `Service.qml`: the timer, the `df` check, and the notification queue.
- `DiskModel.js`: the pure logic (parsing, thresholds, re-arming, text). Kept
  apart so it can be tested without the shell.
- `test/disk-model.test.js`: unit tests for `DiskModel.js`.

## Checks

```
omarchy plugin validate .
node --test test/
```

## Status

- `DiskModel.js` is tested with node (12 tests).
- `manifest.json` passes `omarchy plugin validate`.
- `Service.qml` has **not been run** in a live Omarchy shell. Before relying on
  it, check that a warning appears when a disk is over 90%, and that the warning
  does not repeat after the shell restarts.
- Notification text is plain English. Omarchy's own messages go through
  `omarchy-i18n`, which this plugin does not use yet.
