# PAN 2 and FastPAN2 prompts (structured captions)

PAN 2 (MBZUAI IFM) and FastPAN2, its 8-step distilled FastVideo student, share one prompt format. PAN 2 was trained on structured captions serialized as one-line JSON; free-text prompts render noticeably worse. Always write the prompt as the structured caption below.

## Model facts

- Tasks `t2v` (text alone) and `i2v` (the shot starts from one `first_frame` image). No reference or last-frame input. One continuous shot out.
- 1248×704 (16:9), 24 fps. Durations 5 to 20 s; read the exact choices from `dv_models_get`. Write every time range for the duration you pass as `duration_sec`.
- Video only. Neither model produces sound; never ask for dialogue, music or sound effects.
- `fastpan2` renders in 8 steps with guidance distilled in, which makes it fast enough for drafts and iteration. `pan2` is the 50-step base model with classifier-free guidance and its built-in negative prompt, which makes it much slower but slightly more faithful; use it for final hero shots when time allows. Never write a negative prompt or quality-stack words for either.

## Caption format

Send exactly one JSON object, serialized on one line (no line breaks, compact separators), with these seven keys in this order:

1. `video_style`: the medium and genre, ending with "in one uninterrupted continuous shot."
2. `lighting`: light source, direction and color, and how it falls on the subject.
3. `perspective_view`: viewpoint, framing and the single connected camera path.
4. `subjects_lifecycle`: an array of `{"subject_id":"<|Subject1|>","display_name":"…","subject_attribute":"…"}` for each actor or key object, numbered `<|Subject1|>`, `<|Subject2|>` in order. `subject_attribute` fixes the stable look: age range, build, clothing, materials and colors. Use an empty array for a scene without a tracked subject. Do not declare incidental scenery.
5. `init_frame_visual_description`: one paragraph describing only the still first frame: positions, poses, orientation, setting, foreground and background, materials and light. No future action, no camera travel and no subject IDs in this field. For `i2v`, describe exactly what the first-frame image shows and nothing it does not show.
6. `events`: an array of 1 to 3 phases for 5 s (up to 4 or 5 for 15 to 20 s), each `{"event_index":0,"time_range_sec":"0 to 2","event_description":"…","camera_motion":[{"time_range_sec":"0 to 2","camera_motion":["static"]}],"contained_actions":[{"time_range_sec":"0.2 to 2","action":"<|Subject1|> …"}]}`. Events are contiguous from `0` to the full duration, with at most one decimal place. Every action string starts with its performer's exact subject ID. Subject IDs appear only in `subjects_lifecycle` and action strings.
7. `quality`: `{"video_quality":"…","text_logos_overlays":null,"artifacts":null}`. `video_quality` is one short sentence about the finish that matches the medium, such as crisp product detail or soft film grain. Keep `artifacts` null.

Camera tags come only from this set: `static`, `pan_left`, `pan_right`, `tilt_up`, `tilt_down`, `track_left`, `track_right`, `dolly_forward`, `dolly_backward`, `dolly_up`, `dolly_down`, `zoom_in`, `zoom_out`, `roll_clockwise`, `roll_counterclockwise`, `unstable`. Use each tag at most once per entry, never combine `static` with movement, and keep the tags consistent with `perspective_view` and the event prose.

## Budget

Write English for all descriptive text. Keep the whole caption under about 1,000 words (the hard limit is 1,536 text-encoder tokens; stay well below it), with each event description and the first-frame description under 200 words. Concrete detail beats length.

## Directing rules

- One shot. Event boundaries are phases of the same shot, never cuts, reaction shots, fades, dissolves or viewpoint resets. A multi-shot sequence is several renders, one per shot; repeat each subject's `subject_attribute` word for word in every shot so its look carries over.
- One principal action per 5 s, with a visible result inside the clip. Do not stretch a brief gesture over the whole clip, and do not describe a state change as already done in the first frame.
- Few actors, each described clearly; avoid crowds of independently moving people.
- State contact and support explicitly: hands on the handle, feet on the deck, the object resting on the table.
- Camera movement serves the action and travels plausibly through connected space; prefer slow, motivated moves for hero shots.
- Describe materials and light concretely instead of "8k, ultra detailed, masterpiece".
- Avoid on-screen text, logos, captions and watermarks; the model does not render text reliably, so add titles and logos in editing and keep `text_logos_overlays` null.
- Avoid real, identifiable people, gore and medical or violent imagery. A safety guardrail checks every prompt and video and can reject borderline but harmless requests; if a render is blocked, soften the wording rather than retrying it unchanged.

## Image to video

- The `first_frame` image is the shot's first frame, scaled to cover 1248×704 and center cropped; compose or crop it to 16:9 so nothing important is lost.
- Base `init_frame_visual_description` and `subjects_lifecycle` only on what is visible in the image, in the same words you would use to describe it; do not invent off-frame subjects.
- Continue plausibly from that state: the first event begins from the pose and camera position in the image.
- FastPAN2 can show a small visible jump from the image to the first generated frame. Keep the first half second calm: a static or slow camera and a gentle start to the action, then the main motion.
- To continue a shot, pass the previous shot's last still as `first_frame` with `continue_from`, and describe that still.

## Template (5 s)

```json
{"video_style":"Cinematic product commercial in one uninterrupted continuous shot.","lighting":"Soft key light from upper left with a cool rim light from behind; deep shadows on a dark studio floor.","perspective_view":"Low three-quarter view at table height, slowly dollying forward toward the subject.","subjects_lifecycle":[{"subject_id":"<|Subject1|>","display_name":"Graphics card","subject_attribute":"Matte black graphics card with brushed aluminum edges and two exposed copper heat pipes."}],"init_frame_visual_description":"A matte black graphics card stands upright on a reflective black floor at frame center, its brushed aluminum edge catching a thin line of light. Faint haze hangs in the dark background, and the floor mirrors the card's lower half.","events":[{"event_index":0,"time_range_sec":"0 to 2.5","event_description":"The camera glides forward as the rim light strengthens and traces the card's outline.","camera_motion":[{"time_range_sec":"0 to 2.5","camera_motion":["dolly_forward"]}],"contained_actions":[{"time_range_sec":"0.5 to 2.5","action":"<|Subject1|> brightens as the rim light sweeps along its aluminum edge."}]},{"event_index":1,"time_range_sec":"2.5 to 5","event_description":"The card rotates a quarter turn to face the camera, revealing its copper heat pipes in a warm glint.","camera_motion":[{"time_range_sec":"2.5 to 5","camera_motion":["static"]}],"contained_actions":[{"time_range_sec":"2.5 to 4.8","action":"<|Subject1|> rotates slowly a quarter turn toward the camera."}]}],"quality":{"video_quality":"Crisp product detail with clean reflections and smooth motion.","text_logos_overlays":null,"artifacts":null}}
```

For longer durations, keep the same structure, extend the event time ranges to the full duration and add events only at meaningful changes.
