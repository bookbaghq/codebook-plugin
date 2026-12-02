import assert from 'node:assert/strict'
import { test } from 'node:test'

export function passingTestFile(file, cases) {
  test(file, async (suite) => {
    assert.ok(cases.length > 0, `${file} has no test cases`)
    let completed = 0
    for (const { name, run } of cases) {
      await suite.test(name, async () => {
        await run()
        completed += 1
      })
    }
    // Node can report a parent test as passing when a child was skipped by a filter.
    assert.equal(completed, cases.length, `${file} must run and pass every test case`)
  })
}
