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
    description: 'FastPAN2 (distilled PAN 2): one continuous silent shot from text alone, 1248x704 at 24 fps. The prompt '
      + 'must be a PAN 2 structured caption: one-line JSON with video_style, lighting, perspective_view, subjects_lifecycle, '
      + 'init_frame_visual_description, timed events with camera tags and <|SubjectN|> actions, and quality; load the '
      + 'prompt skill first. No cuts, sound or on-screen text; a subject keeps its look only through identical wording.',
    inputs: {},
    extra: {},
    assignReferenceLabels: assignFasth3ReferenceLabels,
    skill: {
      name: 'fastpan2-text-prompting',
      description: 'Required prompt format for model fastpan2 (PAN 2 structured JSON captions): the seven keys, timed '
        + 'events, camera tags, subject IDs, budget, directing rules and a template.',
      file: 'fastpan2-text-prompting.md',
    },
  },
}
