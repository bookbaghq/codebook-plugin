// Records the connector's tool list for test/connector-tools.mjs: each tool's argument names, the required ones marked "!".
//   node test/support/record-connector-tools.mjs < tools-list.json > test/fixtures/connector-tools.json
// where tools-list.json is what CodeBook's MCP server answers to `tools/list`. Record it from a local CodeBook at the
// version this plugin is released with.
import { text } from 'node:stream/consumers'

const answer = JSON.parse(await text(process.stdin))
const tools = answer.result?.tools ?? answer.tools ?? answer
const rows = tools.map(({ name, inputSchema: { properties = {}, required = [] } }) =>
  `  ${JSON.stringify(name)}: ${JSON.stringify(Object.keys(properties).map(key => key + (required.includes(key) ? '!' : '')))}`)
process.stdout.write(`{\n${rows.sort().join(',\n')}\n}\n`)
