// The first session with the plugin (phase 1, docs/ARCHITECTURE.md).
//
// Neither Claude Code nor Codex tells a plugin that it was installed. The first session that finds nothing of this plugin
// on the computer is that moment: one line says how to set it up. The codebook:setup skill does the rest with the person.

import type { EngineInterface } from 'claude-code'

import { STORE_DATA } from '../pane/factory'

export const WELCOME = 'CodeBook is installed. Type /codebook:setup to sign in and connect this folder to your factory.'

/** Whether this computer has nothing of the plugin's yet. Asked before anything is written (forgetOldData). */
export async function isFirstUse($: EngineInterface): Promise<boolean> {
  return (await $.store.get(STORE_DATA)) === undefined && (await $.store.keys()).length === 0
}

export async function welcome($: EngineInterface): Promise<void> {
  await $.ui.toast(WELCOME, { timeoutMs: 15000 })
}
