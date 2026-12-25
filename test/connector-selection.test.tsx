import { expect, test } from 'claude-code/testing'
import type { EngineInterface } from 'claude-code'
import { call } from '../hooks/connector/connector'

test('a duplicate public connector cannot stand in for the private plugin', async () => {
  const tried: string[] = []
  let calls = 0
  const mcp = {
    async connect(name: string) {
      tried.push(name)
      return tried.length === 1
        ? { isConnected: false, reason: 'unlisted', message: 'unlisted' }
        : { isConnected: true, server: 'claude.ai CodeBook' }
    },
    async call() { calls += 1 },
  }
  const result = await call({ mcp } as unknown as EngineInterface, 'list_factories', {})
  expect(tried).toEqual(['plugin:codebook:codebook', 'codebook'])
  expect(calls).toBe(0)
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.code).toBe('CONNECTOR_UNAVAILABLE')
  expect(result.isSignIn).toBe(false)
  expect(result.message).toContain('ENABLE_CLAUDEAI_MCP_SERVERS=false')
  expect(result.message).toContain('only this session')
})

test('a private connector that needs authentication still asks for sign-in', async () => {
  const mcp = { connect: async () => ({ isConnected: false, reason: 'auth', message: 'auth' }) }
  const result = await call({ mcp } as unknown as EngineInterface, 'list_factories', {})
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.code).toBe('SIGN_IN')
  expect(result.isSignIn).toBe(true)
  expect(result.message).not.toContain('ENABLE_CLAUDEAI_MCP_SERVERS')
})
