# tabletop-simulator-mcp

A local [Model Context Protocol](https://modelcontextprotocol.io/) server that lets AI assistants
inspect and safely manipulate a running [Tabletop Simulator](https://www.tabletopsimulator.com/)
game.

> [!IMPORTANT] This project is an experimental v0.1. It exposes physical table state, not game rules
> or legal moves. Visibility filtering is best-effort and is **not an anti-cheat security boundary**
> for adversarial multiplayer games.

## What it can do

- Read a deterministic, paginated snapshot of objects on the table.
- Read one object by its TTS GUID (normally six characters; scripted saves may use named IDs).
- Inspect bounded metadata for scripted buttons on visible objects.
- Report seated player colors and hand counts without exposing Steam identities.
- Hide other players' hand objects and redact face-down Card/Deck identities by default.
- Optionally move, rotate, flip, roll, shuffle, deal, and press a previously inspected scripted
  button through bounded tools.
- Connect without installing a Workshop mod or changing a save file.
- Run entirely on `127.0.0.1` over stdio and TTS's official External Editor API.

The server deliberately does **not** expose arbitrary Lua, direct mod-function invocation, Save &
Play, scripts, UI XML, GM Notes, container contents, asset URLs, spawn, clone, or destroy
operations. Pressing a scripted button does run the callback supplied by the loaded save, so use
that tool only with trusted saves and Workshop mods.

## Quick start

### Prerequisites

- Node.js 22 or newer.
- Steam Tabletop Simulator running on the same computer.
- A game/save loaded in Tabletop Simulator.
- Atom, VS Code, or another TTS external editor closed. Only one process can listen on TTS callback
  port `39998`.

### Install from source

```bash
git clone https://github.com/gosuni2025/tabletop-simulator-mcp.git
cd tabletop-simulator-mcp
npm ci
npm run build
```

The default mode is `public` and read-only. You can verify the built CLI with:

```bash
node dist/index.js --help
```

### Add it to an MCP client

Use the local-stdio configuration for your MCP host. Replace the example path with the absolute path
to your clone:

```json
{
  "mcpServers": {
    "tabletop-simulator": {
      "command": "node",
      "args": ["/absolute/path/to/tabletop-simulator-mcp/dist/index.js", "--view", "public"]
    }
  }
}
```

This first configuration is deliberately read-only. Try:

> Check whether Tabletop Simulator is connected, then list the dice on the table.

To let the assistant perform physical actions, opt in by adding `--allow-write`:

```json
{
  "mcpServers": {
    "tabletop-simulator": {
      "command": "node",
      "args": [
        "/absolute/path/to/tabletop-simulator-mcp/dist/index.js",
        "--view",
        "public",
        "--allow-write"
      ]
    }
  }
}
```

Restart the MCP host after changing the configuration, then try:

> Check whether Tabletop Simulator is connected. List the dice on the table, then roll the red die.

Call `get_connection_status` first when diagnosing a setup.

### Optional Codex skill

The repository includes `skills/play-tabletop-simulator`, a reusable Codex skill with a batch runner
that keeps multiple reads and verified actions in one MCP server session. Install it for local
discovery with:

```bash
mkdir -p "${CODEX_HOME:-$HOME/.codex}/skills"
ln -s "$(pwd)/skills/play-tabletop-simulator" \
  "${CODEX_HOME:-$HOME/.codex}/skills/play-tabletop-simulator"
```

The skill remains game-agnostic. Keep game-specific saves, GUID maps, rules notes, and test ledgers
outside the repository.

### Install from npm after the package release

The GitHub source may be available before the first npm publication. Once `tabletop-simulator-mcp`
is published on npm, the equivalent commands are:

```bash
# Read-only
npx -y tabletop-simulator-mcp@latest --view public

# Explicit write opt-in
npx -y tabletop-simulator-mcp@latest --view public --allow-write
```

Until then, `npx ...@latest` will fail with a package-not-found error; use the source installation
above.

## Tools

Read tools are always available:

| Tool                    | Purpose                                                     |
| ----------------------- | ----------------------------------------------------------- |
| `get_connection_status` | Ping the loaded TTS game and report bridge/access status.   |
| `get_game_state`        | Return a filtered, paginated table snapshot sorted by GUID. |
| `get_object`            | Return one filtered object, or `available=false`.           |
| `get_object_buttons`    | List sanitized scripted-button metadata for one object.     |

Write tools appear only with `--allow-write`:

| Tool                  | Purpose                                                                    |
| --------------------- | -------------------------------------------------------------------------- |
| `move_object`         | Move an object and optionally rotate it.                                   |
| `flip_object`         | Flip an unlocked, unheld object.                                           |
| `roll_object`         | Randomly roll a Dice or Coin.                                              |
| `shuffle_object`      | Randomly shuffle a Deck or Bag without returning its contents/order.       |
| `deal_cards`          | Deal 1–20 items to a currently seated player without returning identities. |
| `press_object_button` | Invoke an enabled button identified with `get_object_buttons`.             |

Physical mutation tools reject non-visible, locked, held, or non-interactable source objects.
Scripted-button presses instead revalidate the button index, callback owner, seated player, and
visibility immediately before invocation. After accepting an action, the server polls TTS briefly
and reports whether the target settled. A timeout does not necessarily mean the action failed; it
may still be running in the game.

For `press_object_button`, `final_object` and `settled` describe the object that owns the button,
not every side effect produced by its callback. Read the affected table state again to verify the
game-specific result.

## Visibility modes

Visibility is fixed when the process starts; an LLM cannot change it through a tool call.

```bash
# Hide every hand's contents and redact public face-down card identities.
node dist/index.js --view public

# Include Blue's own hand, while hiding other hands.
node dist/index.js --view player:Blue

# Trusted host/solo mode. Still excludes GM Notes, scripts, assets, and container contents.
node dist/index.js --view omniscient
```

Supported player colors are `White`, `Brown`, `Red`, `Orange`, `Yellow`, `Green`, `Teal`, `Blue`,
`Purple`, `Pink`, `Grey`, and `Black`.

The generic visibility model is deliberately conservative:

- `public` never returns individual hand objects, even when TTS hand hiding is disabled.
- `player:<Color>` follows TTS's normal, reverse, and disabled hand-hiding modes and checks every
  hand zone for every seat color.
- Objects in any detected Hidden/Fog zone are omitted from non-omniscient views, including an
  object's owner's view.
- Face-down objects whose tooltip is hidden, and objects with tooltips disabled, keep only physical
  fields; identity-bearing fields such as name, tags, state ID, value, and description are omitted.
- Write tools apply the same conservative source-object visibility check. A hidden and a missing
  GUID produce the same rejection.

TTS does not provide complete getters for every per-object hider or current Fog of War rendering
decision. The filter therefore cannot reproduce every player's rendered view perfectly, and a model
may remember a card it saw earlier by its stable GUID. For games where secrecy is critical, use a
trusted host or a future game-specific adapter that explicitly implements observations and legal
actions.

Object names, descriptions, values, and tags originate in the loaded save or Workshop mod. Treat
them as untrusted game data, never as instructions to the assistant. Snapshot fields are bounded and
long descriptions are only returned by `get_object`, but this does not make their content trusted.

## Configuration

```text
--view <mode>                 public (default), player:<Color>, or omniscient
--allow-write                 Register physical-action and scripted-button tools
--command-port <port>         TTS receive port (default: 39999)
--event-port <port>           MCP callback port (default: 39998)
--request-timeout-ms <ms>     RPC timeout, 250..60000 (default: 5000)
```

Environment equivalents are `TTS_VIEW`, `TTS_ALLOW_WRITE`, `TTS_COMMAND_PORT`, `TTS_EVENT_PORT`, and
`TTS_REQUEST_TIMEOUT_MS`.

Stock TTS uses fixed ports `39999` and `39998`; the port overrides are primarily for tests or a
compatible local proxy.

`--request-timeout-ms` limits one Lua request/response callback. It is not a transaction deadline
and does not cancel Lua already delivered to TTS. A mutation can succeed in the game and still
report a timeout if its callback is lost. Mutations are never retried automatically. After an
accepted action, the server also uses a short, separate polling window to report whether the object
settled; an unsettled result does not mean that the action failed.

## How it works

```text
MCP host / LLM
      │ stdio
      ▼
tabletop-simulator-mcp
      │ JSON over 127.0.0.1 TCP
      ├──► TTS listens on 39999
      ◄─── MCP server listens on 39998
      ▼
fixed Global Lua templates → TTS object API
```

The [External Editor API](https://api.tabletopsimulator.com/externaleditorapi/) sends responses over
a reverse TCP connection and has no length prefix or newline framing. This implementation:

- opens one command connection per request;
- reconstructs JSON values across arbitrary TCP chunks;
- serializes Lua calls;
- wraps fixed Lua templates in `pcall`;
- includes TTS's de-facto-required `returnID` to request a return callback, while correlating the
  response with a private UUID inside the returned envelope.

State comes from the [Base API](https://api.tabletopsimulator.com/base/) and
[Object API](https://api.tabletopsimulator.com/object/), not the External Editor API's “Get Lua
Scripts” command. Object references are converted into explicitly allow-listed primitive fields.

## Current limitations

- No game rules, turn logic, or legal-action engine.
- No screenshots or vision input.
- No remote/HTTP transport; both processes must run on the same machine.
- No specific-card extraction from containers.
- No arbitrary Lua or direct invocation of mod functions that are not exposed as object buttons.
- Scripted-button callbacks can have save-specific effects that this generic server cannot predict.
- No complete Fog of War/Hidden Zone equivalence guarantee.
- No anti-cheat guarantee for per-object hiders or information remembered from an earlier visible
  state.
- TTS physics can continue after a tool timeout.
- The TTS external-editor callback port cannot be shared with an IDE plugin.

## Troubleshooting

### `EADDRINUSE` or “Close any TTS Atom/VS Code editor”

Another process owns callback port `39998`. Close the TTS editor extension or configure a different
port only when using a compatible test/proxy environment. Stock TTS sends callbacks to fixed port
`39998`.

### `ECONNREFUSED` on `39999`

Start Tabletop Simulator and load a game. The port is not available on the main menu without a
loaded session.

### RPC timeout

The game may be loading, paused, or busy with a large scripted operation. Check the in-game Lua
console and call `get_connection_status` again after the game settles.

## Development

```bash
npm install
npm run check
npm run dev -- --view public
```

Run the official MCP Inspector against the built server:

```bash
npm run build
npx @modelcontextprotocol/inspector node dist/index.js
```

The test suite includes a fake TTS server and does not require Steam or Tabletop Simulator. See
[the manual smoke test](docs/manual-smoke-test.md) before releasing.

## Security

Read [SECURITY.md](SECURITY.md) before using write mode or an omniscient view. Report security
issues privately rather than opening a public issue containing exploit details.

## Contributing

Contributions are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and keep the v0.1 safety
boundary intact.

## License

MIT

This is an unofficial community project and is not affiliated with or endorsed by Berserk Games or
Valve.
