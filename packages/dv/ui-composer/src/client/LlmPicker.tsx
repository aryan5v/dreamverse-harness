/**
 * The composer's LLM seat as a provider-grouped popover; lists only providers that can serve a request now, and of
 * those only the models switched on in Settings → Models, plus the model in use.
 */
import { useEffect, useState, useSyncExternalStore, type ComponentType } from 'react'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ModelSelectInjected } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { llmPickerEnabled, llmPickerKey, readLlmPickerChoices, subscribeLlmPicker } from '@dv/ui-kit/llm-picker.ts'
import { useText } from '@dv/ui-kit/locale.ts'
import { OperatorMark } from '@dv/ui-kit/operator-glyph.tsx'
import { DREAMVERSE_NAME, DREAMVERSE_OPERATOR, operatorForNewConversation, type OperatorInfo } from '@dv/ui-kit/operators.ts'
import { PickerPopover, type PickerItem } from './PickerPopover.tsx'
import { ProviderGlyph } from './ProviderGlyph.tsx'
import css from './picker.module.css'

/** The "Run with" face of the seat: the conversation's operator, the operators on offer, and the default for new conversations. */
export interface RunWithFace {
  /** The operator this conversation runs on; undefined for the DreamVerse loop. */
  conversation: { getSnapshot(this: void): string | undefined; subscribe(this: void, listener: () => void): () => void }
  /** Read the operators the host offers. */
  operators(this: void): Promise<readonly OperatorInfo[]>
  /** The `dv-models` settings form that holds the default operator; undefined while the settings client is absent. */
  settings: ConfigForm<{ operator?: string }> | undefined
}

/** The seat's face: the session's model directory plus the providers able to serve a request. */
export interface LlmPickerInjected extends ModelSelectInjected {
  /** Read the provider routes that can serve a request now; null when unknown. */
  routable(this: void): Promise<readonly string[] | null>
  /** The logo of a provider, when its plugin draws one. */
  logoOf(this: void, provider: string): ComponentType<{ size: number }> | undefined
  /** Which operator runs the conversation, and the default operator of new conversations. */
  runWith: RunWithFace
}

const rowOf = (provider: string, model: string): string => JSON.stringify([provider, model])

/**
 * Draw the LLM trigger and its popover. Choosing a model keeps the current effort when the model offers it.
 * @param props - the session directory face and the composer lock.
 * @returns the LLM picker.
 */
export function LlmPicker(
  { locked, available, directory, load, select, routable, logoOf, runWith }: LlmPickerInjected & { locked: boolean },
) {
  const text = useText()
  const state = useSyncExternalStore(listener => directory.subscribe(listener), () => directory.getSnapshot())
  const [routes, setRoutes] = useState<readonly string[] | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [operators, setOperators] = useState<readonly OperatorInfo[]>([])
  const conversationOperator = useSyncExternalStore(runWith.conversation.subscribe, runWith.conversation.getSnapshot)
  const settings = useSyncExternalStore(
    listener => runWith.settings?.subscribe(listener) ?? (() => {}),
    () => runWith.settings?.getSnapshot(),
  )
  const refresh = (): void => {
    if (!available) return
    runWith.operators().then(setOperators, (_unavailable: unknown) => {
      // Without the operator list the popover offers no "Run with" rows.
      setOperators([])
    })
    load()
    routable().then(setRoutes, (_unknown: unknown) => {
      // Without the route list every loaded group stays listed.
      setRoutes(null)
    })
  }
  useEffect(refresh, [available])
  const choices = useSyncExternalStore(subscribeLlmPicker, readLlmPickerChoices)
  if (!available) return null
  const glyph = (provider: string, name: string) => <ProviderGlyph logo={logoOf(provider)} name={name} />
  const operatorGlyph = (id: string, name: string) => <span className={css.glyph} aria-hidden="true"><OperatorMark id={id} name={name} size={12} /></span>
  const operatorName = (id: string): string => operators.find(operator => operator.id === id)?.displayName ?? id
  const savedOperator = operatorForNewConversation(settings?.value?.operator, operators) ?? DREAMVERSE_OPERATOR
  const runChoices: readonly OperatorInfo[] = operators.length === 0 ? []
    : [{ id: DREAMVERSE_OPERATOR, displayName: DREAMVERSE_NAME }, ...operators]
  const runItems: PickerItem[] = runChoices.map(choice => ({
    id: `run:${choice.id}`, group: 'run', label: text(`运行于 ${choice.displayName}`, `Run with ${choice.displayName}`),
    icon: operatorGlyph(choice.id, choice.displayName), selected: savedOperator === choice.id,
    facts: [
      [text('适用于', 'Applies to'), text('新对话', 'New conversations')],
      [text('模型', 'Model'), choice.id === DREAMVERSE_OPERATOR ? text('在此列表中选择', 'Chosen in this list')
        : text('由该工具自己选择', 'Chosen by the harness itself')],
    ],
  }))
  const setRunWith = (id: string): void => {
    setFailure(null)
    const unavailable = text('无法保存运行方式。请重试。', 'Could not save how new conversations run. Try again.')
    if (runWith.settings === undefined || settings?.writable !== true) { setFailure(unavailable); return }
    runWith.settings.mutate([{ op: 'set', path: ['operator'], value: id }], settings.revision).then((saved) => {
      if (!saved) setFailure(text('设置已在别处更改。请重试。', 'Settings changed elsewhere. Try again.'))
    }, (_failed: unknown) => {
      // The transport failed; the saved choice is unchanged.
      setFailure(unavailable)
    })
  }
  const current = state.current
  const routed = state.groups.filter(group => routes === null || routes.includes(group.id)
    || (current !== null && current.provider === group.id))
  const offered = llmPickerEnabled(choices, routed)
  const groups = routed.map(group => ({
    ...group,
    models: group.models.filter(model => offered.has(llmPickerKey(group.id, model.id))
      || (current?.provider === group.id && current.model === model.id)),
  })).filter(group => group.models.length > 0)
  const currentModel = current === null ? undefined
    : state.groups.find(group => group.id === current.provider)?.models.find(model => model.id === current.model)
  const providerLabel = state.groups.find(group => group.id === current?.provider)?.name
  const effortName = currentModel?.reasoning?.efforts.find(effort => effort.id === current?.reasoningEffort)?.name
  const choose = (selection: Parameters<typeof select>[0]): void => {
    setFailure(null)
    select(selection).then((result) => {
      if (result !== undefined && !result.ok) setFailure(result.error.message)
    }, (error: unknown) => { setFailure(error instanceof Error ? error.message : String(error)) })
  }
  // The trigger drops the provider name when the provider's logo already names it; the accessible name keeps it.
  const triggerText = (full: boolean): string => {
    if (conversationOperator !== undefined) return operatorName(conversationOperator)
    if (currentModel === undefined) {
      return current?.model ?? (groups.length === 0 && state.status === 'ready' ? text('连接提供商', 'Connect a provider') : text('选择模型', 'Choose a model'))
    }
    const named = full || (current !== null && logoOf(current.provider) === undefined)
    return [currentModel.name, named ? providerLabel : undefined, effortName].filter(part => part !== undefined).join(' · ')
  }
  const items: PickerItem[] = groups.flatMap(group => group.models.map((model) => {
    const selected = current?.provider === group.id && current.model === model.id
    const efforts = model.reasoning?.efforts ?? []
    return {
      id: rowOf(group.id, model.id), group: group.id, label: model.name, keywords: group.name, selected,
      facts: [
        [text('提供商', 'Provider'), group.name],
        [text('模型', 'Model'), model.id],
        ...efforts.length === 0 ? [] : [[text('推理', 'Reasoning'), efforts.map(effort => effort.name).join(' · ')] as const],
        ...model.description === undefined ? [] : [[text('说明', 'About'), model.description] as const],
      ],
      ...!selected || efforts.length === 0 ? {} : {
        extra: <div className={css.efforts}>
          <span className={css.effortLabel}>{text('推理强度', 'Reasoning effort')}</span>
          <div className={css.effortTrack} role="group" aria-label={text('推理强度', 'Reasoning effort')}>
            {efforts.map(effort => <button key={effort.id} type="button" aria-pressed={current.reasoningEffort === effort.id}
              title={effort.description} onClick={() => { choose({ provider: group.id, model: model.id, reasoningEffort: effort.id }) }}>
              {effort.name}</button>)}
          </div>
        </div>,
      },
    }
  }))
  return <span className="dv-model-choice">
    <PickerPopover label={text('语言模型', 'Language model')} disabled={locked || state.status === 'selecting'}
      value={triggerText(false)} fullValue={triggerText(true)}
      valueIcon={conversationOperator !== undefined ? operatorGlyph(conversationOperator, operatorName(conversationOperator))
        : current === null ? undefined
          : glyph(current.provider, groups.find(group => group.id === current.provider)?.name ?? current.provider)}
      searchLabel={text('搜索模型', 'Search models')} emptyLabel={text('没有匹配的模型。', 'No models match.')}
      noneLabel={() => conversationOperator === undefined
        ? text('还没有可选的模型。请在 设置 → 模型 中连接提供商或开启模型。',
          'No models to pick yet. Connect a provider or switch models on in Settings → Models.')
        : text(`${operatorName(conversationOperator)} 自己选择模型。`, `${operatorName(conversationOperator)} picks its own model.`)}
      leading={runItems}
      onOpen={refresh}
      groups={conversationOperator !== undefined ? []
        : groups.map(group => ({ id: group.id, name: group.name, icon: glyph(group.id, group.name) }))}
      items={conversationOperator !== undefined ? [] : items}
      footer={text('在 设置 → 模型 中连接提供商并选择要显示的模型。', 'Connect providers and choose which models appear in Settings → Models.')}
      onSelect={(id) => {
        if (id.startsWith('run:')) {
          setRunWith(id.slice('run:'.length))
          return true
        }
        const [provider, model] = JSON.parse(id) as [string, string]
        const efforts = groups.find(group => group.id === provider)?.models.find(entry => entry.id === model)?.reasoning
        const keep = current?.reasoningEffort !== undefined
          && efforts?.efforts.some(effort => effort.id === current.reasoningEffort) === true
        const reasoningEffort = keep ? current.reasoningEffort : efforts?.defaultEffort
        choose({ provider, model, ...reasoningEffort === undefined ? {} : { reasoningEffort } })
        return true
      }} />
    {failure === null ? null : <span role="alert" className="dv-model-choice-error">{failure}</span>}
  </span>
}
