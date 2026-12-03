---
description: "This package is the video model catalog of DreamVerse. Provider plugins register one ModelEntry for each model and task in the dvModels service. Each provider plugin translates a RenderRequest into the request of its backend. The agent reads the catalog with the dv_models_list and dv_models_get tools. Open this page to add a provider, a model, or a server, or to see how the agent chooses a model."
kind: "package-reference"
---

# @dv/models

English | [中文](README.zh.md)

## Summary

Use this package to list the video models that a deployment can render with. A provider plugin, such as [`@dv/fastvideo`](../fastvideo/README.md), registers one entry for each model and task that it serves. A consumer, such as [`@dv/shot-render`](../shot-render/README.md), resolves the entry that a key names among its own tasks and renders with one request type. The agent reads the entries with two tools and chooses a model for each shot with one skill. To add a provider, add a provider plugin. To add a model, change one provider plugin. To add a server, change the `Config` row of the provider plugin.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this package once. Mount one or more provider plugins that register models into this package.

### When to choose it

Mount this package in each composition that renders video shots. [`@dv/shot-render`](../shot-render/README.md) injects `dvModels`, so it starts only when this package is mounted. This package renders nothing. A provider plugin, such as [`@dv/fastvideo`](../fastvideo/README.md), supplies each model.

### Minimal configuration

The DreamVerse bundle [`@dv/bundle`](../../bundle/dv/README.md) mounts this package as row `dv-models`:

```yaml
- id: dv-models
  name: '@dv/models'
```

The plugin has three configuration fields. `defaults` maps a modality to the `{ provider, model }` that a new conversation starts on, such as `defaults.video`. A change applies without reloading the plugin. The DreamVerse composer reads it from Settings and, when a conversation without choices opens in the client UI, records each default once as that conversation's `models.select` choice; an absent modality starts on Auto. The catalog itself does not read `defaults`, so sessions created through the SDK or a headless run do not apply it. `operator` (default `dreamverse`) is what a new conversation runs on: `dreamverse` is the DreamVerse agent loop on the chosen LLM, and any other value is the id of an operator the host registers, such as `claude-code`. A change applies without reloading the plugin. The DreamVerse client reads it from Settings when it creates a conversation and passes it as `session.create`'s `operator`; a value the host no longer offers creates a DreamVerse conversation, and the catalog does not read it. `catalogSchemaTimeoutMs` (default 5000) is how long `catalog()` waits for one entry's `schema()` before it lists the entry with a null schema.

<a id="model-keys"></a>
### Model keys

A provider is a video generation system, such as FastVideo, fal, or SGLang. A server is one running backend of a provider. Each entry has a key of four fields. `formatModelKey(key)` writes a key as one string, such as `video/ref2v/fastvideo/fasth3`. `modelKey(params)` reads a key from the `modality`, `task`, `provider` and `model` params of a call; a field that is not a string reads as an empty string. `servesTask(entry, tasks)` tells whether an entry serves one of the given tasks and narrows the entry to those tasks; it reads only the entry's `task`.

| Field | Meaning | Values in this package |
| --- | --- | --- |
| `modality` | The output that the task produces: the `modality` of the primitive that the task runs on. | `video` |
| `task` | The generation task. `TaskMap` declares each task name and maps it to the primitive that it runs on. | `t2v`: a video from the prompt only. `ref2v`: a video from reference media and the prompt, with an optional first frame. `i2v`: a video beginning at one image. `l2v`: a video ending at one image. `fl2v`: a video between first and last images. These endpoint tasks use a prompt and no reference media. `v2v`: the same video regenerated from one reference video, such as a draft upscaled to 2K. |
| `provider` | The name of the provider. The provider plugin sets this name. | Each provider plugin sets its own name, such as `fastvideo`. |
| `model` | The name that the provider gives to the model. | Each provider plugin sets its own names, such as `fasth3`. |

A model that serves two tasks has two entries, one for each task. A primitive is one input and output signature of generation, such as `video`. `PrimitiveTypes` declares one row for each primitive: its `modality`, the `facts` that a request is built from, the `request`, the `result` of `render`, and the `entry` fields that only this primitive reads. This package declares only the `video` row. A plugin adds a primitive row or a task in its own package through TypeScript declaration merging, for example `declare module '@dv/models' { interface TaskMap { v2v: 'video' } }`. The value of a task name is the primitive that the task runs on. `TaskOfPrimitive<P>` is one task of primitive `P`, such as `t2v | ref2v` for `video`. Two plugins can declare the same name with the same value. TypeScript merges the two declarations. Declarations of the same name with different values do not compile.

### Model entries

A provider plugin implements one `ModelEntry` for each key. `ModelEntry<T>` takes the `entry` fields and the types of its facts, request and `render` result from the row of the primitive that task `T` runs on. A `ModelEntry` of a `video` task has the four key fields and the members in this table:

| Member | Contract |
| --- | --- |
| `description` | The strengths and weaknesses of the model. The agent and the user compare descriptions to choose between similar models. |
| `hosting` | Required. `managed` when a hosted service operates the server that runs the model, `self-hosted` when the user does. `dv_models_list` and `dv_models_get` return the value. |
| `facts()` | Resolves with the `RenderModelFacts` that the backend reports. Rejects when the backend cannot be reached. |
| `schema()` | Resolves with a JSON description of the requests that the model accepts: the limits that the agent needs, such as durations, aspect ratios and resolutions, the inputs with their media types and counts, and the parameters in `extra`. The provider plugin defines this JSON. The catalog gives it to the agent unchanged. Rejects when the backend cannot be reached. |
| `validateGenerationRequest(request)` | Resolves with each reason that the model cannot render a `RenderRequest`, one agent-facing sentence for each reason. The reasons include invalid `extra` values. Resolves with an empty list when the model can render the request. Rejects when the backend cannot be reached. |
| `render(request, signal)` | Renders one shot and returns a stream of `RenderStreamEvent` values. Reads each input asset through `dvAssetPool`. Yields one `video_start` event, the `chunk` events, and then one `done` event. Yields exactly one `last_frame` event before `video_start` or after the last `chunk`. Rejects for each backend failure. When `signal` aborts, cancels the render and rejects with the abort reason. |
| `promptSkill` | Optional. The prompt skill of the model for this task: `name`, `description` and `content`. The description names the model and the task and no tool. While the entry is registered and the DSH skill registry is mounted, the catalog registers the skill for the agent. |

### Render requests and render streams

`RenderRequest` is the one request type for all providers. A consumer builds it in the same way for each model. Each provider plugin translates it into the request format of its backend. The `GenerateOptions` type of [`dsh-llm`](../../llm/llm/README.md) has the same role for language models.

| `RenderRequest` field | Meaning |
| --- | --- |
| `prompt` | The text prompt. |
| `references` | The reference assets as asset IDs, in input order. The list is empty for a task without references. |
| `firstFrame` | The asset ID of the image that the video starts from, or `null`. |
| `lastFrame` | The asset ID of the image that the video ends at, or `null`. |
| `frameWidth`, `frameHeight` | The frame size in pixels. A consumer takes it from `frameSizes` in the facts. |
| `numFrames` | The frame count. A consumer takes it from `numFramesByDurationSec` in the facts. |
| `seed` | The random seed. |
| `extra` | The values of the model's own parameters. `schema()` describes them, and `validateGenerationRequest` checks them. |

`references`, `firstFrame` and `lastFrame` carry the distinct `reference`, `first_frame` and `last_frame` inputs of `dv_shot_render`. Providers opt into `fl2v` by registering a catalog entry for that task and validating both image endpoints. Existing records without a last-frame input resolve to `lastFrame: null`. The task does not require audio; sound depends on the selected model.

| `RenderModelFacts` field | Meaning |
| --- | --- |
| `modelId` | The model ID of the backend. The record report of a render keeps it as `model_id`. |
| `aspectRatios` | The aspect ratios that the model renders. The default comes first. |
| `resolutions` | The resolutions that the model renders. The default comes first. |
| `frameSizes` | The `[width, height]` in pixels, by aspect ratio and then by resolution. |
| `minDurationSec`, `maxDurationSec` | The shortest and longest shot, in seconds. |
| `numFramesByDurationSec` | The frame count for each whole-second duration from the minimum to the maximum. |

| `RenderStreamEvent` kind | Meaning |
| --- | --- |
| `last_frame` | `png`: the last frame of the video as PNG bytes. The event comes before `video_start` or after the last `chunk`. |
| `video_start` | `mime`: the media type of the video. |
| `chunk` | `bytes`: the next part of the video bytes. |
| `done` | `timings`: the backend's timings. Keys that end in `_ms` are milliseconds. Other keys are seconds. `durationSec` is optional and reports the delivered video duration when the provider measures it. |

`renderTimings(headers)` reads the `done` timings from the headers of a FastVideo or UniServe answer: `inference_s` from `x-inference-time-s`, and one `<stage>_s` per stage of the JSON object in `x-stage-durations`. An absent header, an `x-stage-durations` that is not JSON, and a value that is not a finite number add no timing, so the provider still yields the finished video.

### The `dvModels` service

A provider plugin calls `register`. A consumer calls the other methods.

| Method | Returns | Semantics |
| --- | --- | --- |
| `register(entry)` | `() => void` | Adds an entry. The returned function removes the entry. A second call of that function does nothing. Throws when an entry with the same key exists. Call `register` inside `ctx.effect`, so that disposal of the provider plugin removes its entries. While the DSH skill registry is mounted, the entry's `promptSkill` is a runtime skill until the entry is removed. |
| `get(key)` | `ModelEntry \| undefined` | The entry with the key, or `undefined`. |
| `resolve(tasks, params)` | `ModelEntry<T>` | The entry with the key that `modelKey(params)` reads, when its task is in `tasks`. Throws `Unknown model "<key>"; call dv_models_list for the models.` when no entry of one of `tasks` has the key. |
| `whileServing(tasks, start)` | `() => void` | Calls `start` when the catalog gains its first entry of one of `tasks`, and calls the disposer that `start` returned when the catalog loses its last such entry. The returned function stops listening and calls that disposer. Pass it to `ctx.effect`, as `@dv/shot-render` does for its operation. |
| `labelTasks(labels)` | `() => void` | Adds the Chinese and English label `{zh, en}` of each task in `labels`, by task name. A primitive declaration labels the tasks that it lists. The returned function removes these labels. A second call of that function does nothing. Throws when one of the tasks has a label, and then adds no label. |
| `taskLabels()` | `Record<string, {zh, en}>` | Every label that `labelTasks` added and that is not removed, by task name. [`@dv/api`](../api/README.md) serves it at `GET /api/dv/tasks`. |
| `list(filter?)` | `ModelEntry[]` | The entries that match each given field of `modality`, `task` and `provider`, in registration order. An absent field matches all entries. |
| `onChanged(listener)` | `() => void` | Calls `listener` after each registration and each removal. The returned function removes the listener. |
| `catalog()` | `Promise<Record<string, JsonValue>[]>` | Every entry as `dv_models_get` returns it, in registration order: the key, the description and the `schema()`. An entry whose `schema()` rejects, or does not answer within the `Config` field `catalogSchemaTimeoutMs` (default 5000 ms), has schema null. [`@dv/api`](../api/README.md) serves it at `GET /api/dv/models`, so the browser and the agent read one catalog. |

The service also registers the tools `dv_models_list` and `dv_models_get`, the skill `video-model-selection`, and the prompt skill of each entry for the agent. It adds nothing to the system prompt.

When `dvProject` is present, `dv_models_select` saves the conversation's default model of one modality (`modality`, such as `video`, `image` or `audio`) as a `models.select` project operation (version 2). `models.select`, `models.load` and `models.unload` are outside the undo history (`OperationSpec.outsideHistory`): the History panel does not list them, undo and redo never change the choice, and a call after an undo keeps the steps that redo restores and their renders. Empty provider and model strings choose Auto for that modality, and a choice of a modality with no configured model is refused. Subsequent agent generations of that modality must use that provider/model until the user or agent changes it (`assertModelSelection`, which every `@dv/generation` operation calls), except a video `v2v` render, which regenerates an existing take with any model; generations of other modalities and user calls are not checked, and existing generations keep their recorded model and task. The composer exposes these defaults beside the operator LLM selector, so users do not need to choose again for each generation. The optional `models` slice rebuilds the choices, per conversation and modality, from every successful `models.select` record of the project in write order, whatever the current position, so a choice survives a restart; a version 1 record, which has no `modality`, is a video choice, and older projects start in Auto. The project summary gives each agent its own conversation's choices, one `<modality>_model` field per modality: `{provider, model}`; `video_model` is null for Auto, and another modality's field is absent for Auto; other conversations' choices are left out. A `models.select` record reads "<modality> model <model>, for the conversation that chose it only" in project updates, so another conversation's agent does not take the choice as its own.

Entries may provide `runtime.status`, `runtime.load`, and `runtime.unload`. Their operation tools are `dv_models_status`, `dv_models_load`, and `dv_models_unload`, with the entry's four key fields. These manage installed weights in GPU memory and never download weights. A managed FastVideo backend loads the requested profile when rendering, serializes model changes with generation, and retains only shared components whose files and loader settings match. Providers without lifecycle support keep their existing rendering behavior and report that explicit lifecycle controls are unavailable.

### What a provider plugin owns

A provider plugin connects one provider to the catalog. [`@dv/fastvideo`](../fastvideo/README.md) is the example to follow. The provider plugin owns these parts:

- The provider name and the protocol of the backend.
- The deployment values in its `Config`, such as the server URL of each model and task.
- All members of each entry that it registers.
- The translation of a `RenderRequest` into a backend request. The plugin reads the bytes and the media type of each asset from `dvAssetPool`. The plugin sends them in the format of the backend.
- The optional `promptSkill` of each entry. The catalog registers it, and the provider plugin registers no skill.

This package owns the key, the entry contract, the request and stream types, the `dvModels` service, the two tools, and the selection skill. It contains no data about a specific model.

<a id="add-a-provider-or-a-model"></a>
### Add a provider or a model

None of these changes edits `@dv/models`:

| Change | Edit |
| --- | --- |
| Add a provider | Add one provider plugin package. |
| Add a model | Change one provider plugin. |
| Add a server | Change the `Config` row of the provider plugin in the composition. |

**No compatibility code.** `@dv/models` has one key format and one entry type. It contains no aliases, adapters, or fallback code for other catalog formats.

The [provider contribution guide](../../../docs/cookbook/adding-a-dreamverse-provider.md) is the procedure for contributors. The repository skill [`dv-add-model-provider`](../../../.agents/skills/dv-add-model-provider/SKILL.md) gives the agent procedure and the checks.

<a id="share-model-registration-code"></a>
### Share model registration code

Provider plugins that map configured aliases to entries use these exports instead of their own registration loops. Call them from `apply`; the registrations are effects of the calling plugin, so unloading the plugin disposes every entry.

| Export | Use |
| --- | --- |
| `assertModelAlias(alias, message)` | Throws `message` for an alias that is not 1 to 120 lowercase letters, digits and hyphens that start with a letter or digit (`MODEL_ALIAS_PATTERN`). Call it for each key of the `models` configuration so a bad alias fails the load. |
| `ModelGroup` | The entries of one configured model: an `id` such as the alias, a `stamp` string that changes when the entries must be rebuilt, and `entries()`, which builds them. |
| `syncModelEntries(ctx, { label, conflict, groups })` | For a provider that resolves its models from configuration alone. It registers `groups()` during the call and again after each `loader/volatile-update`. A group whose stamp is unchanged keeps its entries, and a changed or removed group is disposed. It returns a function that runs one sync. A throw from `groups()` or a key that another plugin registered leaves the registered entries unchanged: the first call fails the plugin load, and later calls reject in the event emitter. |
| `syncModelEntriesAsync(ctx, { label, conflict, stamp, resolve, settled })` | For a provider that reads a remote catalog to resolve its models. `resolve(signal)` returns the groups and one sentence for each configured model that its catalog lacks. Those models are skipped, the others register, and the next sync retries. A sync that a newer one superseded drops its result. A failed current sync disposes every entry. A volatile update never rejects, and the failure reaches `settled`. Unloading aborts `signal` and waits for the running syncs. It returns `{ sync }` for the first sync during `apply` and for discovery routes. |
| `createModelEntryRegistry(dvModels, conflict)` | The registry under both syncs, for a provider that needs its own wiring. `replace(groups)` and `clear()` do not register an effect, so the caller disposes it. |

[`@dv/reactor`](../reactor/README.md) uses `syncModelEntries`, and [`@dv/openrouter`](../openrouter/README.md) uses `syncModelEntriesAsync`.

<a id="share-the-account-status-route"></a>
### Share the account-status route

A provider that needs a credential reports it through `registerAccountRoute(ctx, options)` instead of its own route code. The call registers `GET` and `POST /api/dv/<provider>/account` on `connection.fetch` as an effect of the calling plugin. Both answer an `AccountStatus` (exported from `@dv/models/types`, so a client can read it) with `Cache-Control: no-store`.

| `status` | Meaning |
| --- | --- |
| `missing` | The host has no saved key. The provider is not called. |
| `rejected` | The provider refused the key (`options.isRejected(error)` is true). |
| `unavailable` | The check reached no verdict: a network failure, a timeout, or an unreadable key reference. |
| `needs-setup` | The host cannot run renders. `message` tells the user what to install. A check raises `AccountNeedsSetupError` to answer it. |
| `connected` | The provider accepted the key. `balanceUsd`, `label` and `limitRemainingUsd` are numbers or strings, or null when the provider does not report them. The route drops a `label` that contains the key. |

`GET` checks the saved key from `options.savedKey()`. `POST` takes the JSON body `{ "key": "<candidate>" }` and checks that key without saving it, so Settings verifies a key before it stores one. The body must be exactly that object with a printable-ASCII key of 1 to `MAX_ACCOUNT_KEY_LENGTH` (512) characters and at most 4096 characters in total. Any other body answers 400 with `{ "error": ... }` that does not repeat the body. Each check runs under `options.timeoutSeconds` and the request signal. Neither route logs or echoes a key, and the provider's `check` must not put the key in argv, environment variables or log lines.

`catalogMissingKey(label)` and `catalogFailure(label, rejected)` build the answers of a provider's catalog route: 503 `{ "error": "Set the <label> API key on the host." }` without a key, 401 `{ "error": "<label> rejected the API key." }` when the provider refuses it, and 502 `{ "error": "Could not load <label> models. Check the API key and connection." }` for any other failure. A client reads the status to tell "key rejected" from "could not connect" for every provider.

[`@dv/reactor`](../reactor/README.md) and [`@dv/openrouter`](../openrouter/README.md) use both.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The service keeps the entries in a `Map` by the formatted key. `register` refuses a key that the map contains. Each registration and each removal calls every `onChanged` listener after the map changes. The function that `register` returns removes the entry only while the map holds that same entry. `labelTasks` keeps the labels in a second `Map` by task name and refuses a task that this map contains. A label change calls no `onChanged` listener.

While the DSH tool registry (`tools`) is mounted, the service registers `dv_models_list` and `dv_models_get` as effects. `dv_models_list` filters the entries with its arguments and returns the key and the description of each entry, and `prompt_skill`, the name of its prompt skill, for an entry that has one. `dv_models_get` finds the entry with all four key fields and returns its key, its description and the JSON of its `schema()`. It does not read `facts()`. `@dv/shot-render` reads the facts to build the request.

While the DSH skill registry (`skills`) is mounted, the service registers the runtime skill `video-model-selection` from `skills/video-model-selection.md`. The agent can load the skill. Users cannot call it from the composer. In the same registry, the service registers the `promptSkill` of each entry with the same invocation rule. It registers the skill when the entry or the registry arrives, and removes it when the entry or the registry leaves. Entries that share a skill name share one registration, which stays until the last of those entries leaves.

[`@dv/shot-render`](../shot-render/README.md) registers `shot.render` with `whileServing(['t2v', 'ref2v'], ...)` and gets the entry that a `dv_shot_render` call names with `resolve(['t2v', 'ref2v'], params)`. It builds a `RenderRequest` from the facts of the entry. It checks the request with `validateGenerationRequest`, and then renders the request.

| File | Content |
| --- | --- |
| [`src/index.ts`](src/index.ts) | `Config`, `formatModelKey`, `modelKey`, `servesTask`, `renderTimings`, the `DvModels` service, and the two tools |
| [`src/account.ts`](src/account.ts) | `registerAccountRoute`, `AccountNeedsSetupError`, `catalogMissingKey`, `catalogFailure` |
| [`src/types.ts`](src/types.ts) | `PrimitiveTypes`, `PrimitiveId`, `TaskMap`, `ModalityId`, `TaskOfPrimitive`, `ModelKey`, `RenderModelFacts`, `RenderRequest`, `RenderStreamEvent`, `ModelEntry`, `ModelFilter`, `AccountStatus`, `AccountDetails` |
| [`skills/video-model-selection.md`](skills/video-model-selection.md) | The model selection skill |
| [`tests/models.spec.ts`](tests/models.spec.ts) | The catalog, the tools, the skill, and the system prompt in a Loader composition |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@dv/fastvideo`](../fastvideo/README.md): the provider plugin to use as the example.
- [Provider contribution guide](../../../docs/cookbook/adding-a-dreamverse-provider.md): who can add a provider, which packages to reuse, and how to maintain it.
- [`dv-add-model-provider`](../../../.agents/skills/dv-add-model-provider/SKILL.md): the procedures to add a provider, a model, or a server.
- [`@dv/shot-render`](../shot-render/README.md): the consumer that renders a shot with an entry.
- [`@dv/bundle`](../../bundle/dv/README.md): the rows `dv-models` and `dv-fastvideo`.

-----

Duration-based cloud providers may omit `frameSizes` and `numFramesByDurationSec` when their API does not publish them. They supply exact `durationsSec`; consumers pass `durationSec`, `resolution`, and `aspectRatio` instead of inventing a frame count. Native providers continue to supply pixel geometry and frame counts.

<a id="model-experience"></a>
## Model Experience

### `dv_models_list` tool definition and results

#### What the model sees

While the DSH tool registry is mounted, the agent sees the tool `dv_models_list` with the description below. The tool has three optional string arguments: `modality`, `task` and `provider`. The generated tool catalog does not list DreamVerse tools, so this section quotes the description and the argument descriptions. A call returns one text block with indented JSON: an array of `modality`, `task`, `provider`, `model`, `hosting` and `description` for each matching entry, with `display_name`, `worker_selection` and `prompt_skill` when the entry supplies them. This package adds nothing to the system prompt. The agent reads the catalog only through the two tools and the `video-model-selection` skill.

##### dv_models_list description

```markdown
List the models you can generate with, each with its key (modality, task, provider, model), its description, its hosting, and its display name, worker selection and prompt skill when available.
```

##### dv_models_list argument descriptions

```markdown
- modality: Only models of this modality.
- task: Only models for this task.
- provider: Only models of this provider.
```

#### Token effect

About 95 tokens for the definition, in every request while the tool registry is mounted. A result costs about 30 tokens for each entry, plus the tokens of the entry's description.

#### KV Cache effect

The definition is fixed text in the stable tool section. Registration or removal of entries does not change the definition. Mounting or removing this package changes the tool list and invalidates the cached prefix from the tool section on. The conversation gets each result after its call. The cached prefix before the result does not change.

### `dv_models_get` tool definition and results

#### What the model sees

While the DSH tool registry is mounted, the agent sees the tool `dv_models_get` with the description below. The tool has four required string arguments: `modality`, `task`, `provider` and `model`. A call returns one text block with indented JSON: the four key fields, `description`, and the `schema` JSON of the provider, which holds the limits of the model. A key that names no entry fails the call with `No model has the key <modality>/<task>/<provider>/<model>; call dv_models_list for the models you can use.` A backend that cannot be reached fails the call with the error of the backend.

##### dv_models_get description

```markdown
Read one model by its key from dv_models_list: its description and its schema (its limits, such as durations, aspect ratios and resolutions; the inputs it accepts with their media types and counts; and the parameters it takes in `extra`).
```

##### dv_models_get argument descriptions

```markdown
- modality: The modality of the model, as dv_models_list lists it.
- task: The task of the model, as dv_models_list lists it.
- provider: The provider of the model, as dv_models_list lists it.
- model: The model name, as dv_models_list lists it.
```

#### Token effect

About 170 tokens for the definition, in every request while the tool registry is mounted. The size of a result depends on the description and the schema of the model. A result for `fasth3` in task `ref2v` is about 300 tokens.

#### KV Cache effect

The definition is fixed text in the stable tool section. Registration or removal of entries does not change the definition. Mounting or removing this package changes the tool list and invalidates the cached prefix from the tool section on. The conversation gets each result after its call. The cached prefix before the result does not change.

### `video-model-selection` skill

#### What the model sees

While the DSH skill registry is mounted, the skill catalog that `dsh-tool-skill` renders lists the skill catalog line below. When the agent calls the `skill` tool with `video-model-selection`, the tool result carries `skills/video-model-selection.md`. That file is a nine-step procedure for each shot. The agent gets the candidates for the task of the shot with `dv_models_list` and `dv_models_get`. The agent removes each candidate that cannot render the duration, aspect ratio, resolution, references, or first frame of the shot. Users cannot invoke the skill with `/video-model-selection`.

##### Skill catalog line

```markdown
- `video-model-selection`: How to choose the video model for each shot: the task of the shot, the candidate models and their limits, and when to ask the user.
```

#### Token effect

About 40 tokens in the catalog while the skill registry is mounted. About 400 tokens each time the agent loads the skill.

#### KV Cache effect

Mounting or removing this package changes the skill list. Then `dsh-tool-skill` appends a replacement catalog. A loaded skill body comes after its call as a tool result. The cached prefix before the catalog and before the skill body does not change.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Defaults apply in the client UI only** — `defaults` is applied when the DreamVerse composer opens a conversation without choices in the client UI. Sessions created through the SDK or a headless run start on Auto. Seeding on the host, when a conversation is created, is deferred.

These limits apply to the catalog, its two tools, and its selection skill.

- **Only the selection skill explains tasks** — the text of the two tools names no task and no media type. Step 1 of `video-model-selection` explains only `t2v` and `ref2v`. A plugin can add a task through declaration merging. That task appears in `dv_models_list` results. This package gives the agent no instruction about when to choose that task.
- **No readiness check** — an entry appears in `dv_models_list` when its provider plugin registers it. At that time, the backend of the entry can be unreachable. A backend failure shows only when `dv_models_get` or a render reads the entry.
- **Key fields can contain `/`** — `register` compares keys in the format of `formatModelKey`. `register` does not refuse a `/` in a field. Provider `a/b` with model `c` and provider `a` with model `b/c` have the same formatted key, so the second registration fails. Provider plugins must use names without `/`.
- **`schema()` has no fixed JSON format** — each provider plugin defines its own JSON. `@dv/models` does not check the JSON. Only the agent reads it; no consumer code parses it. The `validateGenerationRequest` member of each entry is the only enforced check of inputs and `extra` values.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
