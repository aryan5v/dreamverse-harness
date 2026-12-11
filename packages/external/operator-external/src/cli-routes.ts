/**
 * Authenticated browser routes over the CLIs behind registered external
 * harnesses: list each installed CLI's detected status (cached, re-probed on
 * request), and run one provider's fixed update command. No route accepts a
 * command or argument; the update route takes only a registered provider name.
 *
 * @module @deepseek-ai/dsh-operator-external/cli-routes
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { ExternalHarnessCli, ExternalHarnessCliStatus } from '@deepseek-ai/dsh-external-harness'

/** Route that lists the CLI status of every provider; `?refresh=1` probes again. */
export const CLI_STATUS_PATH = '/api/external-harness/clis'

/** Route that runs one provider's update command; the JSON body names the provider as `{ "id": "<name>" }`. */
export const CLI_UPDATE_PATH = '/api/external-harness/clis/update'

/** One provider's CLI status as the browser reads it. */
export interface CliStatusEntry extends ExternalHarnessCliStatus {
  /** Provider name, which is also the operator id. */
  readonly id: string
  /** Provider display name. */
  readonly displayName: string
  /** The sign-in command a user runs in a terminal. */
  readonly loginCommand: string
  /** The command the update route runs. */
  readonly updateCommand: string
}

/** A registered provider that runs a CLI. */
interface CliProvider {
  readonly name: string
  readonly displayName: string
  readonly cli: ExternalHarnessCli
}

/** The registered providers that declare a CLI, in registration order. */
function cliProviders(ctx: Context): CliProvider[] {
  return ctx.externalHarness.providers().flatMap(({ name, displayName, cli }) => cli === undefined ? [] : [{ name, displayName, cli }])
}

/** Read one provider's status into its browser entry. */
async function entryOf(provider: CliProvider, refresh: boolean): Promise<CliStatusEntry> {
  return {
    id: provider.name,
    displayName: provider.displayName,
    ...await provider.cli.status(refresh),
    loginCommand: provider.cli.loginCommand.join(' '),
    updateCommand: provider.cli.updateCommand.join(' '),
  }
}

/** The one fixed failure response a route returns after logging the cause on the host. */
function failure(ctx: Context, action: string, error: unknown): Response {
  ctx.logger.warn(`operator-external: ${action} failed: ${error instanceof Error ? error.message : String(error)}`)
  return Response.json({ error: `Could not ${action}. Check the harness log.` }, { status: 500 })
}

/** Read the provider name from an update request body. */
async function requestedId(request: Request): Promise<string | undefined> {
  let body: unknown
  try {
    body = await request.json()
  } catch (_malformed: unknown) {
    // A body that is not JSON names no provider; the route answers 400.
    return undefined
  }
  const id: unknown = typeof body === 'object' && body !== null ? Reflect.get(body, 'id') : undefined
  return typeof id === 'string' ? id : undefined
}

/**
 * Build the CLI status and update routes. Concurrent update requests for one
 * provider share the running update.
 * @param ctx - context carrying the external-harness registry and the logger.
 * @returns the two Fetch routes.
 */
export function cliRoutes(ctx: Context): ConnectionFetchRoute[] {
  const updating = new Map<string, Promise<Response>>()
  const update = async (provider: CliProvider): Promise<Response> => {
    try {
      const result = await provider.cli.update()
      return Response.json({ data: { ...result, agent: await entryOf(provider, true) } })
    } catch (error: unknown) {
      return failure(ctx, `update ${provider.displayName}`, error)
    } finally {
      updating.delete(provider.name)
    }
  }
  return [{
    path: CLI_STATUS_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const refresh = new URL(request.url).searchParams.get('refresh') === '1'
      try {
        return Response.json({ data: await Promise.all(cliProviders(ctx).map(provider => entryOf(provider, refresh))) })
      } catch (error: unknown) {
        return failure(ctx, 'read the coding agents', error)
      }
    },
  }, {
    path: CLI_UPDATE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      const id = await requestedId(request)
      const provider = cliProviders(ctx).find(candidate => candidate.name === id)
      if (provider === undefined) return Response.json({ error: 'Choose an installed coding agent.' }, { status: 400 })
      const running = updating.get(provider.name) ?? update(provider)
      updating.set(provider.name, running)
      return (await running).clone()
    },
  }]
}
