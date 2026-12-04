const assert = require('node:assert/strict')
const { appendFileSync, readFileSync } = require('node:fs')
const { deserialize } = require('node:v8')

module.exports = (origin, requests, responseFile) => {
  globalThis.fetch = async (url, options) => {
    appendFileSync(requests, url.pathname + '\n')
    assert.equal(url.href, origin + '/api/v1/runner/program')
    assert.equal(options.credentials, 'omit')
    assert.ok(['manual', 'error'].includes(options.redirect))
    const {status, headers, chunks} = deserialize(readFileSync(responseFile))
    if (options.redirect === 'error' && status >= 300 && status < 400) throw Error('redirect refused')
    return new Response(new ReadableStream({ start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    }}), {status, headers})
  }
}
