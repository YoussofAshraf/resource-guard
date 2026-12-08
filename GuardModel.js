// Pure logic for the resource guard: disk, memory and CPU. Kept apart from
// Service.qml so it can be tested with node (see test/guard-model.test.js).

// Levels: 0 = none, 1 = warning, 2 = critical, 3 = emergency.
var THRESHOLDS = { 1: 90, 2: 95, 3: 99 }
// A metric that reached a level stays there until it drops to this value, so
// hovering near a threshold does not send a new notification each time.
var REARM = { 1: 85, 2: 90, 3: 94 }

// CPU is averaged over this many samples (30 s each: two minutes) so a short
// build does not trigger the guard.
var CPU_WINDOW = 4

function tierFor(percent) {
  if (percent >= THRESHOLDS[3]) return 3
  if (percent >= THRESHOLDS[2]) return 2
  if (percent >= THRESHOLDS[1]) return 1
  return 0
}

// The level a metric should be at, given its level at the last check.
function nextLevel(previous, percent) {
  var target = tierFor(percent)
  if (target >= previous) return target
  // Falling: keep the old level until the metric drops below its re-arm line.
  if (previous > 0 && percent > REARM[previous]) return previous
  return target
}

// Splits the sampler's output at lines containing only "---".
function splitSections(text) {
  var sections = [""]
  String(text || "").split("\n").forEach(function (line) {
    if (line.trim() === "---") sections.push("")
    else sections[sections.length - 1] += line + "\n"
  })
  return sections
}

// First line of /proc/stat: "cpu  user nice system idle iowait irq softirq ...".
function parseCpuStat(line) {
  var fields = String(line || "").trim().split(/\s+/)
  if (fields[0] !== "cpu") return null
  var numbers = fields.slice(1).map(Number)
  if (numbers.length < 4 || numbers.some(isNaN)) return null
  var total = numbers.reduce(function (sum, n) { return sum + n }, 0)
  var idle = numbers[3] + (numbers[4] || 0) // idle + iowait
  return { busy: total - idle, total: total }
}

// Percentage of CPU time spent busy between two /proc/stat readings.
function cpuPercent(previous, current) {
  if (!previous || !current) return null
  var deltaTotal = current.total - previous.total
  if (deltaTotal <= 0) return null
  return Math.round((100 * (current.busy - previous.busy)) / deltaTotal)
}

function rollingAverage(values, size) {
  if (values.length < size) return null
  var recent = values.slice(-size)
  return Math.round(recent.reduce(function (a, b) { return a + b }, 0) / size)
}

// Percentage of RAM in use, from /proc/meminfo (MemAvailable counts memory
// that can be reclaimed, which is what "full" should mean to the user).
function parseMemInfo(text) {
  var total = /MemTotal:\s+(\d+)\s+kB/.exec(String(text || ""))
  var available = /MemAvailable:\s+(\d+)\s+kB/.exec(String(text || ""))
  if (!total || !available) return null
  var totalKb = Number(total[1])
  if (totalKb <= 0) return null
  return Math.round((100 * (totalKb - Number(available[1]))) / totalKb)
}

// Parses `df --output=source,target,pcent` output. The first line is the
// header. Returns [{ source, target, percent }].
function parseDf(text) {
  var rows = []
  var lines = String(text || "").split("\n")
  for (var i = 1; i < lines.length; i++) {
    var fields = lines[i].trim().split(/\s+/)
    if (fields.length < 3) continue
    var percent = parseInt(fields[fields.length - 1], 10)
    if (isNaN(percent)) continue
    rows.push({
      source: fields[0],
      target: fields.slice(1, fields.length - 1).join(" "),
      percent: percent
    })
  }
  return rows
}

// readings: {
//   disks: [{ source, target, percent }] or null if df could not be read,
//   ram: percent or null,
//   cpu: percent (rolling average) or null
// }
// state: { key: level }, from the last check. Keys are "disk:<source>", "ram"
// and "cpu". Returns the notifications to send and the state to save.
function evaluate(readings, state) {
  var previous = state || {}
  var next = {}
  var notify = []

  function check(key, percent, row) {
    var before = previous[key] || 0
    if (percent === null || percent === undefined) {
      // Not readable this time: keep what we knew.
      if (before > 0) next[key] = before
      return
    }
    var level = nextLevel(before, percent)
    if (level > 0) next[key] = level
    if (level > before) {
      notify.push({
        metric: row.metric,
        level: level,
        percent: percent,
        target: row.target
      })
    }
  }

  if (readings.disks === null || readings.disks === undefined) {
    Object.keys(previous).forEach(function (key) {
      if (key.indexOf("disk:") === 0) next[key] = previous[key]
    })
  } else {
    var seen = {}
    readings.disks.forEach(function (row) {
      // Btrfs subvolumes (/ and /home) share one device and report the same
      // usage, so warn about each device once.
      if (seen[row.source]) return
      seen[row.source] = true
      check("disk:" + row.source, row.percent, { metric: "disk", target: row.target })
    })
  }

  check("ram", readings.ram, { metric: "ram", target: "" })
  check("cpu", readings.cpu, { metric: "cpu", target: "" })

  return { notify: notify, state: next }
}

var HEADLINES = {
  disk: ["", "Disk almost full", "Disk nearly full", "Disk full"],
  ram: ["", "Memory almost full", "Memory nearly full", "Memory full"],
  cpu: ["", "CPU busy", "CPU very busy", "CPU maxed out"]
}

function warningText(item) {
  var critical = item.level >= 2
  var description
  if (item.metric === "disk") {
    description = item.target + " is " + item.percent + "% full. Free some space before updating or saving large files."
  } else if (item.metric === "ram") {
    description = "Memory is " + item.percent + "% in use. Close some apps to avoid slowdowns or processes being killed."
  } else {
    description = "CPU averaged " + item.percent + "% over the last two minutes. Check for a process that is using it all."
  }
  return {
    urgency: critical ? "critical" : "normal",
    headline: HEADLINES[item.metric][item.level],
    description: description
  }
}

// The state is saved as JSON in the shell's persistent state.
function parseState(text) {
  try {
    var parsed = JSON.parse(text || "{}")
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    var clean = {}
    Object.keys(parsed).forEach(function (key) {
      var level = Number(parsed[key])
      if (level >= 1 && level <= 3) clean[key] = level
    })
    return clean
  } catch (e) {
    return {}
  }
}

function serializeState(state) {
  return JSON.stringify(state || {})
}

if (typeof module !== "undefined") {
  module.exports = {
    THRESHOLDS: THRESHOLDS,
    REARM: REARM,
    CPU_WINDOW: CPU_WINDOW,
    tierFor: tierFor,
    nextLevel: nextLevel,
    splitSections: splitSections,
    parseCpuStat: parseCpuStat,
    cpuPercent: cpuPercent,
    rollingAverage: rollingAverage,
    parseMemInfo: parseMemInfo,
    parseDf: parseDf,
    evaluate: evaluate,
    warningText: warningText,
    parseState: parseState,
    serializeState: serializeState
  }
}
