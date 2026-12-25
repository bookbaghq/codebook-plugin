// The model no longer has everything its tools answered. The next call that begins a story asks for the whole guide.
import { guides } from './runs.mjs'

export default function onShorter({ run }) {
  guides.delete(run.id)
  return null
}
