// Pure logic for the disk guard. Kept apart from Service.qml so it can be
// tested with node (see test/disk-model.test.js).

var WARN_PERCENT = 90
var CRITICAL_PERCENT = 95
// A warned filesystem only re-arms once it drops this low, so a disk hovering
// around 90% does not send a new warning every time it ticks over.
var REARM_PERCENT = 85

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

// warned is the list of sources warned about earlier. Returns the rows to
// notify about now, and the sources that stay warned for the next check.
function evaluate(rows, warned) {
  var already = warned || []
  var notify = []
  var nextWarned = []
  var seen = {}
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i]
    // Btrfs subvolumes (/ and /home) share one device and report the same
    // usage, so warn about each device once.
    if (seen[row.source]) continue
    seen[row.source] = true

    var wasWarned = already.indexOf(row.source) !== -1
    if (row.percent >= WARN_PERCENT) {
      nextWarned.push(row.source)
      if (!wasWarned) notify.push(row)
    } else if (wasWarned && row.percent > REARM_PERCENT) {
      nextWarned.push(row.source)
    }
  }
  return { notify: notify, warned: nextWarned }
}

function warningText(row) {
  var critical = row.percent >= CRITICAL_PERCENT
  return {
    urgency: critical ? "critical" : "normal",
    headline: critical ? "Disk nearly full" : "Disk almost full",
    description: row.target + " is " + row.percent + "% full. Free some space before updating or saving large files."
  }
}

// The warned list is saved as JSON in the shell's persistent state.
function parseWarned(text) {
  try {
    var parsed = JSON.parse(text || "[]")
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch (e) {
    return []
  }
}

function serializeWarned(list) {
  return JSON.stringify(list)
}

if (typeof module !== "undefined") {
  module.exports = {
    WARN_PERCENT: WARN_PERCENT,
    CRITICAL_PERCENT: CRITICAL_PERCENT,
    REARM_PERCENT: REARM_PERCENT,
    parseDf: parseDf,
    evaluate: evaluate,
    warningText: warningText,
    parseWarned: parseWarned,
    serializeWarned: serializeWarned
  }
}
