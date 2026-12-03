/**
 * FastPAN2 text-to-video through FastVideo's OpenAI API.
 * @module @dv/fastvideo/fastpan2
 */
import type { TaskId } from '@dv/models'
import { assignFasth3ReferenceLabels } from './fasth3.ts'
import type { ServedTask } from './types.ts'

/** The tasks this plugin serves `fastpan2` for. */
export const FASTPAN2: { [T in TaskId]?: ServedTask } = {
  t2v: {
    description: 'FastPAN2: a video from the prompt alone. A subject keeps its look only as far as the same words describe '
      + 'it, and no shot starts from an earlier shot\'s last still.',
    inputs: {},
    extra: {},
    assignReferenceLabels: assignFasth3ReferenceLabels,
    skill: {
      name: 'fastpan2-text-prompting',
      description: 'Model limits and prompt rules for model fastpan2 for task t2v: one shot from text, subject, action, '
        + 'setting, camera and style.',
      file: 'fastpan2-text-prompting.md',
    },
  },
}
