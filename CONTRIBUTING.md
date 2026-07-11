# Contributing

Thanks for helping make Tabletop Simulator usable through MCP.

## Set up

Use Node.js 22 or 24.

```bash
npm install
npm run check
```

`npm run check` verifies formatting, strict TypeScript, unit/integration tests, and the production
build. Tests use ephemeral loopback ports and a fake TTS process.

## Design rules

- Keep MCP on stdio and TTS connections on `127.0.0.1` unless a separately reviewed transport is
  introduced.
- Do not add arbitrary Lua, Save & Play, scripts/UI, GM Notes, raw `getJSON`, or object-destruction
  tools to the default server.
- Treat every value returned from TTS as untrusted input.
- Treat object names, descriptions, values, and tags as untrusted game data, not model instructions;
  keep output fields and collection sizes bounded.
- Add Zod bounds for every tool input and recheck important preconditions inside Lua.
- Never interpolate user input directly into Lua. Encode JSON into a collision-safe Lua long string.
- Mutations must not retry automatically after dispatch.
- Read and write paths must use equivalent visibility rules. Missing and non-visible objects must
  not be distinguishable through mutation errors.
- Filter/redact before applying user-visible name or tag filters to avoid secret side channels.
- Do not copy code from repositories without an explicit compatible license.

## Tests expected for protocol changes

At minimum cover TCP fragmentation, unrelated messages, request correlation, Lua compile errors,
timeouts, callback EOF handling, callback-port conflicts, connection refusal, malformed input, and
cleanup. Compile-error message ID `3` must reject the one serialized active request immediately; it
must not wait for the normal request timeout or poison the next queued request.

A change to visibility logic must add a secret-marker regression test proving the sensitive value is
absent from the final output. Keep explicit coverage for:

- all hand indexes for every seat color;
- normal, reverse, and disabled `Hands.hiding` modes;
- face-down/tooltip-hidden name, description, tag, state, value, and rotation-value redaction;
- omission of Hidden/Fog object counts;
- equivalent read and write visibility checks;
- identical missing/non-visible action rejection.

The generated-Lua tests intentionally verify small policy invariants rather than snapshotting the
whole script. Complete visibility behavior still requires the manual TTS matrix below.

## Manual testing

Follow [docs/manual-smoke-test.md](docs/manual-smoke-test.md) with a clean TTS save before proposing
a release. Never use a valuable unsaved session for mutation testing.
