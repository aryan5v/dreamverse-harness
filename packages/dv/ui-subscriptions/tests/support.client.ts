/** In-memory host and remote doubles for the subscription card specs. */
import { vi } from 'vitest'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PiAiRoutes, RouteView, SubscriptionHost } from '../src/client/host.ts'
import type { AuthorizationRemote, SignInFrame } from '../src/client/sign-in.ts'

/** A host that keeps routes and credentials in memory and logs each write in order. */
export function fakeHost(initial: { routes?: Record<string, RouteView>; credentials?: string[]; failStore?: boolean } = {}) {
  const routes = new Map(Object.entries(initial.routes ?? {}))
  const credentials = new Set(initial.credentials ?? [])
  const log: string[] = []
  const host: SubscriptionHost = {
    route: async provider => routes.get(provider) ?? null,
    async setRoute(provider, profile) {
      log.push(`set ${provider} ${JSON.stringify(profile)}`)
      routes.set(provider, { apiKeyEnv: profile['apiKeyEnv'], displayName: profile['displayName'] })
    },
    async unsetRoute(provider) { log.push(`unset ${provider}`); routes.delete(provider) },
    configured: async ref => credentials.has(ref),
    async store(ref, value) {
      if (initial.failStore === true) throw new Error('Could not store the credential.')
      log.push(`store ${ref} ${value}`)
      credentials.add(ref)
    },
    async remove(ref) { log.push(`remove ${ref}`); credentials.delete(ref) },
  }
  return { host, routes, credentials, log }
}

/** A config form with a settable snapshot and a recorded mutate. */
export class FakeForm implements ConfigForm<PiAiRoutes> {
  private listeners = new Set<() => void>()
  snapshot: ConfigFormSnapshot<PiAiRoutes>
  mutate = vi.fn<ConfigForm<PiAiRoutes>['mutate']>(async () => true)
  set = vi.fn(async () => true)
  unset = vi.fn(async () => true)
  constructor(snapshot: Partial<ConfigFormSnapshot<PiAiRoutes>> = {}) {
    this.snapshot = { status: 'ready', writable: true, mode: 'host', revision: 3, base: {}, user: {}, value: { providers: {} }, ...snapshot }
  }
  getSnapshot(): ConfigFormSnapshot<PiAiRoutes> { return this.snapshot }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  replace(snapshot: Partial<ConfigFormSnapshot<PiAiRoutes>>): void {
    this.snapshot = { ...this.snapshot, ...snapshot }
    for (const listener of [...this.listeners]) listener()
  }
}

/** A pushable async stream, so a spec decides when each frame arrives. */
export function channel() {
  const queue: SignInFrame[] = []
  let wake: (() => void) | undefined
  let closed = false
  let failure: Error | undefined
  const poke = (): void => { wake?.(); wake = undefined }
  return {
    push(frame: SignInFrame) { queue.push(frame); poke() },
    end() { closed = true; poke() },
    fail(error: Error) { failure = error; poke() },
    async *frames(): AsyncGenerator<SignInFrame> {
      for (;;) {
        const next = queue.shift()
        if (next !== undefined) { yield next; continue }
        if (failure !== undefined) throw failure
        if (closed) return
        await new Promise<void>((resolve) => { wake = resolve })
      }
    },
  }
}

/** An authorization remote with one flow whose attempt a spec drives through a channel. */
export function fakeRemote(options: { signedIn?: boolean; inFlight?: boolean; offered?: boolean; listFails?: boolean } = {}) {
  const state = { signedIn: options.signedIn === true, inFlight: options.inFlight === true }
  const stream = { current: channel() }
  const calls: string[] = []
  const answer = (name: string, fail = false) => async (...args: string[]) => {
    calls.push(`${name} ${args.join(' ')}`)
    return fail ? { ok: false, error: { message: `${name} refused` } } : { ok: true }
  }
  const remote: AuthorizationRemote = {
    async list() {
      if (options.listFails === true) return { ok: false, error: { message: 'list refused' } }
      return { ok: true, value: options.offered === false ? [] : [{ key: 'llm-pi-ai/openai-codex', label: 'ChatGPT', ...state }] }
    },
    begin: (request, signal) => {
      calls.push(`begin ${request.key}`)
      stream.current = channel()
      void signal
      return stream.current.frames()
    },
    answer: answer('answer'),
    decline: answer('decline'),
    cancel: answer('cancel'),
    signOut: async (key) => { calls.push(`signOut ${key}`); state.signedIn = false; return { ok: true } },
  }
  return { remote, state, stream, calls, answerFails: answer }
}
