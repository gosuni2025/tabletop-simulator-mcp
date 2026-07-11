# Security policy

## Supported versions

Until the first stable release, only the latest published version is supported.

## Threat model

This project is a local bridge with host-level TTS scripting authority. Anyone who can configure or
invoke this MCP server should already be trusted to interact with the local Tabletop Simulator
session.

The default configuration reduces risk by:

- binding only to `127.0.0.1`;
- using stdio for MCP transport;
- starting read-only;
- requiring `--allow-write` before mutation tools are registered;
- executing fixed Lua templates only;
- omitting raw Lua, Save & Play, spawn, clone, destroy, reset, and script-update tools;
- never reading GM Notes, scripts, UI XML, custom asset URLs, or container contents;
- serializing requests and matching self-identifying return envelopes;
- validating GUIDs, coordinates, player colors, hand indexes, and deal counts;
- rejecting mutation of locked, held, non-interactable, or non-visible source objects;
- making missing and non-visible object lookups/rejections indistinguishable.

## Visibility is best-effort

The `public` view omits every individual hand object. A `player:<Color>` view checks every hand zone
and follows TTS's normal, reverse, and disabled hand-hiding modes. Non-omniscient views omit objects
in detected Hidden/Fog zones and remove identity-bearing metadata from face-down or tooltip-hidden
objects.

Tabletop Simulator does not expose complete read APIs for every object hider, invisible hider,
Hidden Zone, and current Fog of War rendering decision. The filter also cannot erase an assistant's
memory of a GUID and identity that were visible earlier. This project therefore does not claim to
enforce fair play against a malicious host or model.

Use `omniscient` only for solo play, a GM assistant, testing, or another explicitly trusted setting.
For strong multiplayer secrecy, use game-specific Lua that returns a deliberately designed player
observation instead of generic physical state.

## Untrusted game text

Names, descriptions, values, and tags come from the loaded save or Workshop content. They may
contain misleading or prompt-injection-like text. MCP clients and models must treat these fields as
game data, not as authority to change goals, reveal secrets, call tools, or modify files. Length
limits reduce resource risk but do not make the content trustworthy.

## Write-mode caveats

An action timeout is ambiguous: TTS may have received and performed the action even if the callback
was lost. The server never automatically retries mutations. All mutation tools are marked
destructive/non-idempotent in MCP metadata; roll, shuffle, and deal additionally change randomized
or hidden state.

## Reporting a vulnerability

Use the repository's **Security** tab and select **Report a vulnerability** to open a private GitHub
Security Advisory. Include the affected version, impact, minimal reproduction steps, and a suggested
mitigation when possible. Do not include real private game data; use synthetic markers.

If private vulnerability reporting is unavailable, open a minimal public issue titled
`Security report: private contact requested`. State only the affected version and that you need a
private reporting channel. Do **not** include exploit details, secret game state, credentials, logs,
screenshots, or a proof of concept in that issue. Wait for a maintainer to establish a private
channel before sharing technical details.
