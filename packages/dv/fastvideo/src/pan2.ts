/**
 * PAN 2 and FastPAN2 (its 8-step distilled student) through FastVideo's OpenAI API: one continuous silent shot from a
 * structured caption, from text alone or from a first-frame image.
 * @module @dv/fastvideo/pan2
 */
import type { TaskId } from '@dv/models'
import { assignFasth3ReferenceLabels } from './fasth3.ts'
import type { ServedTask } from './types.ts'

/** The prompt skill both models share: PAN 2's structured caption format. */
const PAN2_SKILL: ServedTask['skill'] = {
  name: 'pan2-prompting',
  description: 'Required prompt format for models pan2 and fastpan2 (PAN 2 structured JSON captions), tasks t2v and '
    + 'i2v: the seven keys, timed events, camera tags, subject IDs, first-frame rules, budget, directing rules and a '
    + 'template.',
  file: 'pan2-prompting.md',
}

/** What every PAN 2 entry tells the agent about the prompt. */
const CAPTION_RULE = 'The prompt must be a PAN 2 structured caption: one-line JSON with video_style, lighting, '
  + 'perspective_view, subjects_lifecycle, init_frame_visual_description, timed events with camera tags and '
  + '<|SubjectN|> actions, and quality; load the prompt skill first. No cuts, sound or on-screen text.'

/**
 * The tasks of one PAN 2 model.
 * @param name - the creator-facing model name in the entry descriptions.
 * @returns the text-to-video and first-frame image-to-video tasks.
 */
function pan2Tasks(name: string): { [T in TaskId]?: ServedTask } {
  return {
    t2v: {
      description: `${name}: one continuous silent shot from text alone, 1248x704 at 24 fps. ${CAPTION_RULE} A subject `
        + 'keeps its look only through identical wording.',
      inputs: {},
      extra: {},
      assignReferenceLabels: assignFasth3ReferenceLabels,
      skill: PAN2_SKILL,
    },
    i2v: {
      description: `${name}: one continuous silent shot that starts from a first-frame image, 1248x704 at 24 fps. `
        + `${CAPTION_RULE} The first-frame description must describe only what the image shows.`,
      inputs: { first_frame: { min: 1, mediaTypes: ['image'] } },
      extra: {},
      assignReferenceLabels: assignFasth3ReferenceLabels,
      skill: PAN2_SKILL,
    },
  }
}

/** The tasks this plugin serves `pan2` (the 50-step base model) for. */
export const PAN2 = pan2Tasks('PAN 2')

/** The tasks this plugin serves `fastpan2` (the 8-step distilled model) for. */
export const FASTPAN2 = pan2Tasks('FastPAN2 (distilled PAN 2, 8 steps)')
