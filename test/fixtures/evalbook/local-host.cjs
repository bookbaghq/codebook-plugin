// Preloaded only in the isolated host's Node processes, including the detached runner.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { appendFileSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const home = process.env.HOME
const site = 'https://evalbook.example'
require('node:os').userInfo = () => ({ homedir: home })
function record(event) {
  appendFileSync(join(home, 'events'), JSON.stringify(event) + '\n')
}

globalThis.fetch = async (input, options) => {
  const url = String(input)
  if (url === site + '/api/v1/runner/program') {
    assert.ok(['manual', 'error'].includes(options.redirect))
    assert.equal(options.credentials, 'omit')
    record({ kind: 'download', url })
    return new Response(readFileSync(join(home, 'served.mjs')))
  }
  assert.equal(url, site + '/project/api/proofHosts/claim')
  assert.equal(options.redirect, 'error')
  assert.equal(options.method, 'POST')
  assert.equal(options.headers.Authorization, undefined)
  const { payload, signature } = JSON.parse(options.body)
  assert.ok(signature)
  record({
    kind: 'claim',
    id: payload.id,
    repository: payload.repository,
    leaseStatus: payload.lease_status === true,
    digest: createHash('sha256').update(readFileSync(process.argv[1])).digest('hex'),
  })
  return Response.json({ data: true, job: null })
}
