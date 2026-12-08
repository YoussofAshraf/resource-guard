// Run with: node --test test/
const test = require("node:test")
const assert = require("node:assert/strict")
const M = require("../DiskModel.js")

const header = "Filesystem Mounted on Use%\n"

test("parseDf reads source, target and percent, skipping the header", () => {
  const rows = M.parseDf(
    "Filesystem Mounted on Use%\n/dev/sda2 / 39%\n/dev/sdb1 /mnt/big disk 91%\n"
  )
  assert.deepEqual(rows, [
    { source: "/dev/sda2", target: "/", percent: 39 },
    { source: "/dev/sdb1", target: "/mnt/big disk", percent: 91 },
  ])
})

test("parseDf returns no rows for empty or header-only output", () => {
  assert.deepEqual(M.parseDf(""), [])
  assert.deepEqual(M.parseDf(undefined), [])
  assert.deepEqual(M.parseDf(header), [])
})

test("parseDf ignores lines without a numeric percent", () => {
  assert.deepEqual(M.parseDf(header + "garbage line\n/dev/sda2 / -\n"), [])
})

test("nothing is reported below the warning level", () => {
  const r = M.evaluate([{ source: "/dev/a", target: "/", percent: 89 }], [])
  assert.deepEqual(r.notify, [])
  assert.deepEqual(r.warned, [])
})

test("crossing 90% notifies once", () => {
  const rows = [{ source: "/dev/a", target: "/", percent: 90 }]
  const first = M.evaluate(rows, [])
  assert.equal(first.notify.length, 1)
  assert.deepEqual(first.warned, ["/dev/a"])

  const second = M.evaluate(rows, first.warned)
  assert.deepEqual(second.notify, [])
  assert.deepEqual(second.warned, ["/dev/a"])
})

test("a warned disk stays warned while above 85%, so hovering does not re-notify", () => {
  let warned = ["/dev/a"]
  for (const percent of [89, 86]) {
    const r = M.evaluate([{ source: "/dev/a", target: "/", percent }], warned)
    assert.deepEqual(r.notify, [])
    assert.deepEqual(r.warned, ["/dev/a"])
    warned = r.warned
  }
})

test("a warned disk re-arms at 85% and notifies again on the next crossing", () => {
  // The re-arm rule is "above 85% stays warned", so 85% itself re-arms.
  const atRearm = M.evaluate([{ source: "/dev/a", target: "/", percent: 85 }], ["/dev/a"])
  assert.deepEqual(atRearm.warned, [])
  const again = M.evaluate([{ source: "/dev/a", target: "/", percent: 91 }], atRearm.warned)
  assert.equal(again.notify.length, 1)
})

test("a source missing from the latest df output is dropped from warned", () => {
  const r = M.evaluate([{ source: "/dev/other", target: "/x", percent: 10 }], ["/dev/a"])
  assert.deepEqual(r.warned, [])
})

test("rows sharing one device (btrfs subvolumes) are warned about once", () => {
  const rows = [
    { source: "/dev/sda2", target: "/", percent: 95 },
    { source: "/dev/sda2", target: "/home", percent: 95 },
  ]
  const r = M.evaluate(rows, [])
  assert.equal(r.notify.length, 1)
  assert.equal(r.notify[0].target, "/")
})

test("two different full devices each notify", () => {
  const rows = [
    { source: "/dev/a", target: "/", percent: 92 },
    { source: "/dev/b", target: "/home", percent: 93 },
  ]
  assert.equal(M.evaluate(rows, []).notify.length, 2)
})

test("warningText uses critical urgency at 95% and above", () => {
  const normal = M.warningText({ target: "/", percent: 90 })
  assert.equal(normal.urgency, "normal")
  assert.equal(normal.headline, "Disk almost full")
  assert.match(normal.description, /^\/ is 90% full\./)

  const critical = M.warningText({ target: "/home", percent: 95 })
  assert.equal(critical.urgency, "critical")
  assert.equal(critical.headline, "Disk nearly full")
})

test("parseWarned and serializeWarned round-trip, and bad input reads as empty", () => {
  const list = ["/dev/a", "/dev/b"]
  assert.deepEqual(M.parseWarned(M.serializeWarned(list)), list)
  assert.deepEqual(M.parseWarned("not json"), [])
  assert.deepEqual(M.parseWarned('{"a":1}'), [])
  assert.deepEqual(M.parseWarned(""), [])
})
