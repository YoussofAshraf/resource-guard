// Run with: node --test test/
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const M = require("../GuardModel.js")

const header = "Filesystem Mounted on Use%\n"

// --- tiers and hysteresis -------------------------------------------------

test("tierFor maps percentages to 0-3 at 90, 95 and 99", () => {
  assert.equal(M.tierFor(89), 0)
  assert.equal(M.tierFor(90), 1)
  assert.equal(M.tierFor(94), 1)
  assert.equal(M.tierFor(95), 2)
  assert.equal(M.tierFor(98), 2)
  assert.equal(M.tierFor(99), 3)
  assert.equal(M.tierFor(100), 3)
})

test("nextLevel jumps straight to the highest level reached", () => {
  assert.equal(M.nextLevel(0, 99), 3)
})

test("nextLevel keeps a level while the metric is above its re-arm line", () => {
  assert.equal(M.nextLevel(1, 86), 1) // above 85
  assert.equal(M.nextLevel(1, 85), 0) // at 85 it re-arms
  assert.equal(M.nextLevel(2, 91), 2) // above 90
  assert.equal(M.nextLevel(2, 90), 1) // at 90 it falls to warning
  assert.equal(M.nextLevel(3, 95), 3) // above 94
  assert.equal(M.nextLevel(3, 94), 1) // at 94 it falls to warning
})

// --- parsing --------------------------------------------------------------

test("splitSections splits on --- lines", () => {
  const s = M.splitSections("cpu  1 2 3 4\n---\nMemTotal: 1 kB\n---\nFilesystem x\n")
  assert.equal(s.length, 3)
  assert.match(s[0], /^cpu {2}1 2 3 4\n$/)
  assert.match(s[1], /MemTotal/)
  assert.match(s[2], /Filesystem/)
})

test("parseCpuStat reads busy and total from the cpu line", () => {
  // user=100 nice=0 system=50 idle=800 iowait=50 => total 1000, idle 850, busy 150
  const t = M.parseCpuStat("cpu  100 0 50 800 50 0 0 0 0 0")
  assert.deepEqual(t, { busy: 150, total: 1000 })
})

test("parseCpuStat rejects other lines and short input", () => {
  assert.equal(M.parseCpuStat("cpu0 1 2 3 4"), null)
  assert.equal(M.parseCpuStat("cpu 1 2"), null)
  assert.equal(M.parseCpuStat(""), null)
})

test("parseCpuStat works on real /proc/stat output when available", (t) => {
  if (!fs.existsSync("/proc/stat")) return t.skip("no /proc/stat")
  const line = fs.readFileSync("/proc/stat", "utf8").split("\n")[0]
  const parsed = M.parseCpuStat(line)
  assert.ok(parsed, "real cpu line should parse")
  assert.ok(parsed.total > 0)
  assert.ok(parsed.busy >= 0 && parsed.busy <= parsed.total)
})

test("cpuPercent is busy share between two readings", () => {
  const a = { busy: 100, total: 1000 }
  const b = { busy: 250, total: 1500 } // +150 busy of +500 total
  assert.equal(M.cpuPercent(a, b), 30)
})

test("cpuPercent is null without a previous reading or with no elapsed time", () => {
  assert.equal(M.cpuPercent(null, { busy: 1, total: 2 }), null)
  const a = { busy: 1, total: 2 }
  assert.equal(M.cpuPercent(a, { busy: 1, total: 2 }), null)
})

test("rollingAverage waits for a full window", () => {
  assert.equal(M.rollingAverage([10, 20, 30], 4), null)
  assert.equal(M.rollingAverage([10, 20, 30, 40], 4), 25)
  assert.equal(M.rollingAverage([0, 0, 100, 100, 100, 100], 4), 100)
})

test("parseMemInfo uses MemAvailable, not MemFree", () => {
  const text = "MemTotal:       1000 kB\nMemFree:         100 kB\nMemAvailable:    250 kB\n"
  assert.equal(M.parseMemInfo(text), 75)
})

test("parseMemInfo returns null for missing or zero totals", () => {
  assert.equal(M.parseMemInfo("MemTotal: 1000 kB\n"), null)
  assert.equal(M.parseMemInfo("MemTotal: 0 kB\nMemAvailable: 0 kB\n"), null)
  assert.equal(M.parseMemInfo(""), null)
})

test("parseMemInfo works on real /proc/meminfo when available", (t) => {
  if (!fs.existsSync("/proc/meminfo")) return t.skip("no /proc/meminfo")
  const p = M.parseMemInfo(fs.readFileSync("/proc/meminfo", "utf8"))
  assert.ok(Number.isInteger(p) && p >= 0 && p <= 100)
})

test("parseDf reads source, target and percent, skipping the header", () => {
  const rows = M.parseDf(
    header + "/dev/sda2 / 39%\n/dev/sdb1 /mnt/big disk 91%\n"
  )
  assert.deepEqual(rows, [
    { source: "/dev/sda2", target: "/", percent: 39 },
    { source: "/dev/sdb1", target: "/mnt/big disk", percent: 91 },
  ])
})

test("parseDf returns no rows for empty, header-only or garbage input", () => {
  assert.deepEqual(M.parseDf(""), [])
  assert.deepEqual(M.parseDf(undefined), [])
  assert.deepEqual(M.parseDf(header), [])
  assert.deepEqual(M.parseDf(header + "garbage line\n/dev/sda2 / -\n"), [])
})

// --- evaluate -------------------------------------------------------------

test("nothing is reported below 90%", () => {
  const r = M.evaluate({ disks: [{ source: "/dev/a", target: "/", percent: 89 }], ram: 50, cpu: 10 }, {})
  assert.deepEqual(r.notify, [])
  assert.deepEqual(r.state, {})
})

test("crossing 90% notifies once, then stays quiet", () => {
  const readings = { disks: [{ source: "/dev/a", target: "/", percent: 90 }], ram: null, cpu: null }
  const first = M.evaluate(readings, {})
  assert.equal(first.notify.length, 1)
  assert.equal(first.notify[0].level, 1)
  assert.deepEqual(first.state, { "disk:/dev/a": 1 })

  const second = M.evaluate(readings, first.state)
  assert.deepEqual(second.notify, [])
  assert.deepEqual(second.state, { "disk:/dev/a": 1 })
})

test("99% sends one emergency notification, not three", () => {
  const r = M.evaluate({ disks: null, ram: 99, cpu: null }, {})
  assert.equal(r.notify.length, 1)
  assert.equal(r.notify[0].level, 3)
  assert.equal(r.notify[0].metric, "ram")
  assert.equal(r.state.ram, 3)
})

test("rising from warning to critical notifies again", () => {
  const first = M.evaluate({ disks: null, ram: 91, cpu: null }, {})
  const second = M.evaluate({ disks: null, ram: 96, cpu: null }, first.state)
  assert.equal(second.notify.length, 1)
  assert.equal(second.notify[0].level, 2)
})

test("a metric that falls back re-arms and notifies again on the next crossing", () => {
  const up = M.evaluate({ disks: null, ram: 91, cpu: null }, {})
  const down = M.evaluate({ disks: null, ram: 84, cpu: null }, up.state)
  assert.deepEqual(down.state, {})
  const again = M.evaluate({ disks: null, ram: 91, cpu: null }, down.state)
  assert.equal(again.notify.length, 1)
})

test("an unreadable metric keeps its saved level", () => {
  const r = M.evaluate({ disks: null, ram: null, cpu: null }, { ram: 2, cpu: 1, "disk:/dev/a": 1 })
  assert.equal(r.state.ram, 2)
  assert.equal(r.state.cpu, 1)
  assert.equal(r.state["disk:/dev/a"], 1)
})

test("a disk that disappears from df is dropped from state", () => {
  const r = M.evaluate({ disks: [{ source: "/dev/other", target: "/x", percent: 10 }], ram: null, cpu: null }, { "disk:/dev/a": 1 })
  assert.equal(r.state["disk:/dev/a"], undefined)
})

test("btrfs subvolumes sharing one device are warned about once", () => {
  const disks = [
    { source: "/dev/sda2", target: "/", percent: 95 },
    { source: "/dev/sda2", target: "/home", percent: 95 },
  ]
  const r = M.evaluate({ disks, ram: null, cpu: null }, {})
  assert.equal(r.notify.length, 1)
  assert.equal(r.notify[0].target, "/")
})

test("two different full devices each notify", () => {
  const disks = [
    { source: "/dev/a", target: "/", percent: 92 },
    { source: "/dev/b", target: "/home", percent: 93 },
  ]
  assert.equal(M.evaluate({ disks, ram: null, cpu: null }, {}).notify.length, 2)
})

test("disk, RAM and CPU are tracked independently", () => {
  const r = M.evaluate({
    disks: [{ source: "/dev/a", target: "/", percent: 91 }],
    ram: 96,
    cpu: 99,
  }, {})
  assert.equal(r.notify.length, 3)
  assert.deepEqual(r.notify.map((n) => n.metric).sort(), ["cpu", "disk", "ram"])
})

// --- messages and state ---------------------------------------------------

test("warningText uses critical urgency from 95% upward", () => {
  const warn = M.warningText({ metric: "disk", level: 1, percent: 90, target: "/" })
  assert.equal(warn.urgency, "normal")
  assert.equal(warn.headline, "Disk almost full")
  assert.match(warn.description, /^\/ is 90% full\./)

  const critical = M.warningText({ metric: "disk", level: 2, percent: 95, target: "/home" })
  assert.equal(critical.urgency, "critical")
  assert.equal(critical.headline, "Disk nearly full")

  const emergency = M.warningText({ metric: "ram", level: 3, percent: 99, target: "" })
  assert.equal(emergency.urgency, "critical")
  assert.equal(emergency.headline, "Memory full")
  assert.match(emergency.description, /^Memory is 99% in use\./)
})

test("CPU and RAM messages name the metric in plain words", () => {
  assert.equal(M.warningText({ metric: "cpu", level: 1, percent: 90, target: "" }).headline, "CPU busy")
  assert.equal(M.warningText({ metric: "cpu", level: 3, percent: 99, target: "" }).headline, "CPU maxed out")
  assert.equal(M.warningText({ metric: "ram", level: 1, percent: 90, target: "" }).headline, "Memory almost full")
})

test("parseState and serializeState round-trip, and bad input reads as empty", () => {
  const state = { "disk:/dev/a": 2, ram: 3, cpu: 1 }
  assert.deepEqual(M.parseState(M.serializeState(state)), state)
  assert.deepEqual(M.parseState("not json"), {})
  assert.deepEqual(M.parseState("[1,2]"), {})
  assert.deepEqual(M.parseState(""), {})
  assert.deepEqual(M.parseState('{"ram":9,"cpu":"x","disk:/dev/a":2}'), { "disk:/dev/a": 2 })
})

test("manifest has the text fields the plugin marketplace requires", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"))
  for (const field of ["id", "name", "version", "author", "description", "license"]) {
    assert.ok(typeof manifest[field] === "string" && manifest[field].trim(), field + " is missing")
  }
})

test("manifest id and plugin folder files are present", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"))
  assert.equal(manifest.kinds.join(","), "service")
  assert.ok(fs.existsSync(path.join(__dirname, "..", "Service.qml")))
})
