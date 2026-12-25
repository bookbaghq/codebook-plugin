import type { TurnUsage } from 'claude-code'

// Standard USD per million tokens, https://platform.claude.com/docs/en/about-claude/pricing
// 2026-12-21. List comparisons for subscription requests, never a provider bill.
// The host reports the actual model ID, even when a helper was launched with an alias.
type Rates = readonly [input: number, output: number, read: number, write: number, hour: number]
const opus: Rates = [5, 25, .5, 6.25, 10]
const sonnet: Rates = [3, 15, .3, 3.75, 6]
const haiku: Rates = [1, 5, .1, 1.25, 2]
const rates = new Map<string, Rates>([
  ['claude-fable-5-2', [8, 40, .2, 10, 16]],
  ['claude-mythos-5-2', [8, 40, .2, 10, 16]],
  ['claude-fable-5-1', [10, 50, .25, 12.5, 20]],
  ['claude-mythos-5-1', [10, 50, .25, 12.5, 20]],
  ['claude-fable-5', [10, 50, 1, 12.5, 20]],
  ['claude-mythos-5', [10, 50, 1, 12.5, 20]],
  ['claude-opus-5-6', [4, 20, .2, 5, 8]], ['claude-opus-5-5', [4, 20, .2, 5, 8]],
  ['claude-opus-5', opus], ['claude-opus-4-8', opus], ['claude-opus-4-7', opus],
  ['claude-opus-4-6', opus], ['claude-opus-4-5', opus], ['claude-opus-4-5-20251101', opus],
  ['claude-sonnet-5-6', [2, 10, .1, 2.5, 4]], ['claude-sonnet-5-5', [2, 10, .1, 2.5, 4]], ['claude-sonnet-5', [2, 10, .1, 2.5, 4]],
  ['claude-sonnet-4-6', sonnet], ['claude-sonnet-4-5', sonnet], ['claude-sonnet-4-5-20250929', sonnet],
  ['claude-haiku-4-5', haiku], ['claude-haiku-4-5-20251001', haiku],
])

export function estimateRequest(t: TurnUsage): number | undefined {
  const { input_tokens: fresh, output_tokens: output, cache_read_input_tokens: read,
    cache_creation_input_tokens: write, ephemeral_1h_input_tokens: hour = 0, ephemeral_5m_input_tokens: short = 0 } = t
  if (![fresh, output, read, write, hour, short].every(n => Number.isSafeInteger(n) && n >= 0) || hour + short > write) return
  const schedule: Rates | undefined = t.model === 'claude-haiku-5-5'
    ? fresh + read + write > 100000 ? [.5, 2.5, .05, .625, 1] : [.1, .5, .01, .125, .2]
    : rates.get(t.model)
  if (!schedule) return
  const [i, o, r, w, h] = schedule
  return (fresh * i + output * o + read * r + (write - hour) * w + hour * h) / 1e6
}
