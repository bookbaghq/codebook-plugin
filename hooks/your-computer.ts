// /factory folder, /factory folders and /factory computer: the person's settings on this computer (local.ts), set
// and read in the chat. Nothing here calls CodeBook except to turn a factory's name into its id.

import type { EngineInterface } from 'claude-code'

import {
  changeFactory,
  checkoutLines,
  checkoutPathOf,
  checkoutsOf,
  factoryOfRepo,
  factorySettings,
  folderFromPath,
  folderState,
  forgetFolder,
  readComputer,
  repoKey,
  RUNS_MAX,
  saveFolder,
  savedLine,
  settingsLines,
} from './local'

/** A factory as the person names it, turned into its id and name (null: CodeBook did not know it, or was not asked). */
export type FactoryResolver = (word: string) => Promise<{ factory: string; name: string | null } | null>

export const FOLDER_USAGE = '/factory folder <owner/repo> <path> [--clone | --existing] — set the build folder on this computer (/factory folder <owner/repo> --forget forgets it)'
export const FOLDERS_USAGE = '/factory folders — every build folder saved on this computer, checked now'
export const COMPUTER_USAGE = '/factory computer [<factory> here on|off | runs <1-8> | cloud <station> on|off] — your settings on this computer: run your stories here by default, runs at once here, stations kept in CodeBook\'s cloud'

/** `/factory folders`. */
export async function foldersText($: EngineInterface): Promise<string> {
  const list = checkoutsOf(await readComputer($))
  if (list.length === 0) return `No build folder is saved on this computer yet. Claude asks for one when a factory first needs it, or: ${FOLDER_USAGE}`
  return ['Build folders on this computer (kept here only, never sent to CodeBook):', ...(await checkoutLines($, list))].join('\n')
}

/** `/factory folder <repo> <path> [--clone | --existing]` and `/factory folder <repo> --forget`. */
export async function folderCommand($: EngineInterface, args: string[]): Promise<string> {
  const flags = new Set(args.filter(word => word.startsWith('--')))
  const [repo, path] = args.filter(word => !word.startsWith('--'))
  if (!repo || !/^[^/\s]+\/[^\s]+$/.test(repoKey(repo))) return `Usage: ${FOLDER_USAGE}`
  const repository = repoKey(repo)
  if (flags.has('--forget')) {
    return (await forgetFolder($, repository))
      ? `The build folder for ${repository} is forgotten on this computer. Claude asks for one the next time a factory needs it.`
      : `No build folder was saved for ${repository} on this computer.`
  }
  if (!path) return `Usage: ${FOLDER_USAGE}`
  const mode = flags.has('--clone') ? 'clone_into' : flags.has('--existing') ? 'existing' : null
  const read = await folderFromPath($, repository, path, mode)
  if (read === null) return `"${path}" is not a folder: give an absolute path or one under ~/. Usage: ${FOLDER_USAGE}`
  const before = (await readComputer($)).repositories[repository]
  const saved = await saveFolder($, repository, read.path, read.mode, before?.factory ?? (await factoryOfRepo($, repository)))
  const checkoutPath = checkoutPathOf(repository, saved) ?? read.path
  const state = await folderState($, repository, saved)
  const more = state?.state === 'ok' ? ''
    : state?.state === 'other_origin' ? ` Note: ${checkoutPath} is a checkout of ${state.origin ?? 'another repository'}, not ${repository}.`
      : ` It is not cloned yet: the manager offers to clone it there before a run starts.`
  return `${savedLine(repository, checkoutPath)}${more}`
}

/** `/factory computer …`. */
export async function computerCommand($: EngineInterface, args: string[], resolve: FactoryResolver): Promise<string> {
  const computer = await readComputer($)
  if (args.length === 0) {
    const factories = Object.keys(computer.factories)
    const parts = factories.map(id => {
      const settings = factorySettings(computer, id)
      return [`${settings.name ? `"${settings.name}"` : id}:`, ...settingsLines(settings).map(line => `  ${line.replace(/^- /, '').replace(/\. .*$/, '.')}`)].join('\n')
    })
    return [
      'Your settings on this computer (kept here only, never sent to CodeBook):',
      parts.length > 0 ? parts.join('\n') : `No factory has settings here yet: each one runs your stories in CodeBook's cloud unless you start them here, up to 3 runs here at once, and keeps no station in the cloud.`,
      await foldersText($),
      `Change them: ${COMPUTER_USAGE}`,
    ].join('\n\n')
  }
  // The factory's name may be several words: the setting's keyword ends it.
  const at = args.findIndex(word => ['here', 'runs', 'cloud'].includes(word.toLowerCase()))
  if (at <= 0) return `Usage: ${COMPUTER_USAGE}`
  const word = args.slice(0, at).join(' ')
  const [setting = '', ...rest] = args.slice(at)
  const found = await resolve(word).catch(() => null)
  const known = Object.entries(computer.factories).find(([id, one]) => id === word || (one.name ?? '').toLowerCase() === word.toLowerCase())
  const id = found?.factory ?? known?.[0] ?? word
  const name = found?.name ?? known?.[1].name ?? (found === null && known === undefined ? word : null)
  const label = name ? `"${name}"` : id
  const onOff = (value: string | undefined): boolean | null => (value?.toLowerCase() === 'on' ? true : value?.toLowerCase() === 'off' ? false : null)
  switch (setting.toLowerCase()) {
    case 'here': {
      const on = onOff(rest[0])
      if (on === null) return `Usage: /factory computer <factory> here on|off`
      await changeFactory($, id, name, entry => { entry.run_here_by_default = on })
      return on
        ? `On this computer your stories in ${label} now run here by default: the manager starts them with run_location "here".`
        : `On this computer your stories in ${label} no longer run here by default: without a location they run in CodeBook's cloud (or where their proposal says).`
    }
    case 'runs': {
      const count = Number(rest[0])
      if (!Number.isInteger(count) || count < 1 || count > RUNS_MAX) return `Runs at once on this computer is a whole number from 1 to ${RUNS_MAX}. Usage: /factory computer <factory> runs <1-${RUNS_MAX}>`
      await changeFactory($, id, name, entry => { entry.runs_at_once = count })
      return `On this computer at most ${count} run${count === 1 ? '' : 's'} of ${label} now work at once.`
    }
    case 'cloud': {
      const on = onOff(rest.at(-1))
      const station = rest.slice(0, -1).join(' ')
      if (on === null || station === '') return `Usage: /factory computer <factory> cloud <station> on|off`
      await changeFactory($, id, name, entry => {
        const list = (entry.cloud_stations ?? []).filter(one => one.station.toLowerCase() !== station.toLowerCase() && (one.name ?? '').toLowerCase() !== station.toLowerCase())
        entry.cloud_stations = on ? [...list, { station }] : list
      })
      return on
        ? `On this computer ${station} in ${label} is now kept in CodeBook's cloud: when one of its runs waits for you here, the manager moves it to the cloud (set_station_cloud), and a cloud run is billed.`
        : `On this computer ${station} in ${label} runs here again with your stories.`
    }
    default:
      return `Usage: ${COMPUTER_USAGE}`
  }
}
