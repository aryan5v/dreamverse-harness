# Harness operations

Use these tools when something about DreamVerse or the machine it runs on is broken, or when the user asks how the harness is set up. Diagnose before you change anything, explain what you found in the user's terms, and change only what the diagnosis names. Every change needs the user's approval.

## Diagnose first

Call `dv_ops_status` and `dv_ops_recent_errors` together before proposing a fix.

- `dv_ops_status` answers one health report: each configured LLM route and whether it is usable, the default operator model, the generation providers and their models, the hardware workers, and process and disk facts. Read it when a provider is rejected, a render fails, the machine may be out of disk, or the user asks what is configured.
- `dv_ops_recent_errors` answers the most recent failed turns and failed tool calls of this conversation, plus the host log tail when one is configured. Read it when a render errors, an unexpected tool result arrives, or the user reports something that "stopped working". The `code` field tells a rejected credential (`MISSING_CREDENTIAL`, `INVALID_CREDENTIAL`) from a provider or transport failure.

Read `dv_ops_config_get` for the settings of one allow-listed plugin when the report points at its configuration, such as an LLM route's provider profile or a generation provider's server address.

## Explain

Say what the diagnosis found, in the user's words: which route is unusable and why, which turn or tool failed with which code, what the disk headroom is. Name the tool you called and the field you read it from. Do not change a setting the diagnosis does not implicate.

## Fix with approval

Both changing tools ask the user before they run; never retry around a denial.

- `dv_ops_switch_model` changes the default operator model for new conversations. Use it when the current default route is rejected or the user asks for a different model. It validates that an adapter serves the route and that the credential the profile names is stored. It does not change a conversation already running.
- `dv_ops_config_set` applies path-addressed edits to one allow-listed plugin's settings, without restating redacted secrets. Read the plugin with `dv_ops_config_get` first, copy its `revision` into `expected_revision`, and set or unset only the paths the diagnosis names. The answer is the redacted settings after the write.

After a fix, call `dv_ops_status` again and confirm the route or setting is now healthy. If the failure is a missing credential or a provider-side outage, tell the user what only they can do; the operations tools cannot enter secrets.
