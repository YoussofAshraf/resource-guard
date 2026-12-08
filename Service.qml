import QtQuick
import Quickshell
import Quickshell.Io
import "DiskModel.js" as DiskModel

// Headless service: no bar widget, panel or overlay. It checks how full the
// root and home filesystems are and sends a notification when one crosses the
// warning level.
Item {
  id: root

  property var shell: null

  readonly property int checkIntervalMs: 10 * 60 * 1000
  readonly property var watchedPaths: ["/", Quickshell.env("HOME")]

  // Sources already warned about, as JSON. Saved so a shell restart does not
  // repeat a warning the user has already seen.
  PersistentProperties {
    id: persisted
    reloadableId: "io.github.youssofashraf.disk-guard"
    property string warnedSources: "[]"
  }

  // Warnings waiting to be sent. omarchy-notification-send runs one at a time.
  property var notifyQueue: []

  Timer {
    interval: root.checkIntervalMs
    running: true
    repeat: true
    triggeredOnStart: true
    onTriggered: root.check()
  }

  function check() {
    if (checkProcess.running) return
    checkProcess.command = ["df", "--output=source,target,pcent"].concat(root.watchedPaths)
    checkProcess.running = true
  }

  function evaluate(output) {
    var rows = DiskModel.parseDf(output)
    // df failed or printed nothing: keep the saved state rather than
    // treating every filesystem as having drained.
    if (rows.length === 0) return

    var result = DiskModel.evaluate(rows, DiskModel.parseWarned(persisted.warnedSources))
    persisted.warnedSources = DiskModel.serializeWarned(result.warned)
    for (var i = 0; i < result.notify.length; i++) {
      root.notifyQueue.push(DiskModel.warningText(result.notify[i]))
    }
    root.drainQueue()
  }

  function drainQueue() {
    if (notifyProcess.running || notifyQueue.length === 0) return
    var message = notifyQueue.shift()
    notifyProcess.command = [
      "omarchy-notification-send",
      "-u", message.urgency,
      message.headline,
      message.description
    ]
    notifyProcess.running = true
  }

  Process {
    id: checkProcess
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.evaluate(text)
    }
  }

  Process {
    id: notifyProcess
    // Deferred: the process still reports running while it signals exit.
    onExited: Qt.callLater(root.drainQueue)
  }
}
