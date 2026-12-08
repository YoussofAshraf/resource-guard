import QtQuick
import Quickshell
import Quickshell.Io
import "GuardModel.js" as GuardModel

// Headless service: no bar widget, panel or overlay. Every 30 seconds it reads
// CPU load, memory use and the root and home filesystems, and sends a
// notification when one of them crosses a level (90% warning, 95% critical,
// 99% emergency).
Item {
  id: root

  property var shell: null

  readonly property int sampleIntervalMs: 30 * 1000
  readonly property string homePath: Quickshell.env("HOME")

  // Level of each metric at the last check, as JSON. Saved so a shell restart
  // does not repeat a notification the user has already seen.
  PersistentProperties {
    id: persisted
    reloadableId: "io.github.youssofashraf.resource-guard"
    property string guardState: "{}"
  }

  // Previous /proc/stat reading, and recent CPU percentages for the average.
  property var previousCpu: null
  property var cpuHistory: []

  // Notifications waiting to be sent. omarchy-notification-send runs one at a time.
  property var notifyQueue: []

  Timer {
    interval: root.sampleIntervalMs
    running: true
    repeat: true
    triggeredOnStart: true
    onTriggered: root.sample()
  }

  function sample() {
    if (sampleProcess.running) return
    // Three sections separated by "---" lines: CPU counters, memory totals,
    // then df for the root and home filesystems. Each section is read on its
    // own, so one failing does not stop the others.
    sampleProcess.command = [
      "sh", "-c",
      "head -n 1 /proc/stat; echo ---; " +
      "grep -E '^(MemTotal|MemAvailable):' /proc/meminfo; echo ---; " +
      "df --output=source,target,pcent \"$@\" 2>/dev/null",
      "sh", "/", root.homePath
    ]
    sampleProcess.running = true
  }

  function evaluate(output) {
    var sections = GuardModel.splitSections(output)

    var cpuNow = GuardModel.parseCpuStat(sections[0])
    var cpuInstant = GuardModel.cpuPercent(root.previousCpu, cpuNow)
    if (cpuNow) root.previousCpu = cpuNow
    if (cpuInstant !== null) {
      var history = root.cpuHistory.concat([cpuInstant])
      root.cpuHistory = history.slice(-GuardModel.CPU_WINDOW)
    }
    var cpuAverage = GuardModel.rollingAverage(root.cpuHistory, GuardModel.CPU_WINDOW)

    var disks = GuardModel.parseDf(sections[2])

    var result = GuardModel.evaluate({
      disks: disks.length > 0 ? disks : null,
      ram: GuardModel.parseMemInfo(sections[1]),
      cpu: cpuAverage
    }, GuardModel.parseState(persisted.guardState))

    persisted.guardState = GuardModel.serializeState(result.state)
    for (var i = 0; i < result.notify.length; i++) {
      root.notifyQueue.push(GuardModel.warningText(result.notify[i]))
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
    id: sampleProcess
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
