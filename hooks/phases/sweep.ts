// At session start: what gone sessions and long forgotten repositories left on this computer is removed. One part that
// fails is tried again by the next session; the others go on.

import type { EngineInterface } from 'claude-code'

import { sweepComputer } from '../computer/local'
import { sweepClaims } from '../guard/claims'
import { sweepMeters } from '../usage/monitoring'
import { sweepChoices } from './choose'
import { sweepDecisions } from './decide'
import { sweepRepositories } from './repository'

export async function sweep($: EngineInterface): Promise<void> {
  await sweepRepositories($).catch(() => {})
  await sweepDecisions($).catch(() => {})
  await sweepChoices($).catch(() => {})
  await sweepMeters($).catch(() => {})
  await sweepComputer($).catch(() => {})
  await sweepClaims($).catch(() => {})
}
