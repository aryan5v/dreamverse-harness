# FastPAN2 text prompts

FastPAN2 renders one shot from the prompt alone: task `t2v`, no reference, first-frame or last-frame input. Read the configured model's schema for its duration, aspect ratio and resolution; a typical deployment renders 5 s at 1248×704 (16:9).

Write one continuous shot in plain sentences: the subject and how it looks, the action from start to end, the setting and lighting, the camera framing and movement, and the visual style. Describe a recurring subject with the same words in every shot, because nothing else carries its look from shot to shot. Keep one action per shot; split a longer story into several shots.
