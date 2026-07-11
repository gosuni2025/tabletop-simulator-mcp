# Manual Tabletop Simulator smoke test

Use a disposable local save. Never run mutation tests against a valuable unsaved session. Close
Atom/VS Code TTS editor extensions first.

## Prepare the test table

Create or load a table with:

- seated Blue and Red players;
- one public pawn, one public die, one public deck, and one public face-down card;
- two Blue hand zones, each containing a card;
- at least one Red hand card;
- a Hidden Zone containing a pawn, die, and deck whose GUIDs you record before hiding them;
- a public face-down card named `SECRET_FACE_NAME`, described as `SECRET_FACE_DESCRIPTION`, and
  tagged `SECRET_FACE_TAG` with normal face-down hiding enabled;
- a trusted scripted object with one button whose object-owned callback causes an obvious,
  reversible table change;
- if convenient, a multi-state card/object so the face-down response can also be checked for
  `state_id`.

Use synthetic marker values only. Record the GUIDs of the public and later-hidden objects before
starting the checks.

Build the server:

```bash
npm ci
npm run build
```

## Connection and public read-only mode

Start the MCP Inspector without write access:

```bash
npx @modelcontextprotocol/inspector node dist/index.js --view public
```

1. Call `get_connection_status`; confirm `connected=true`, `callback_listening=true`,
   `access=read-only`, and `view=public`.
2. List tools. Confirm only `get_connection_status`, `get_game_state`, `get_object`, and
   `get_object_buttons` are present.
3. Call `get_game_state` with `limit=200`. Confirm objects are sorted by GUID and the response
   contains no scripts, GM Notes, asset URLs, container contents, or individual hand objects.
4. Confirm the response has no `omitted_private_objects` field. Add or remove an object inside the
   Hidden Zone and verify no returned private-object counter reveals that change.
5. Locate the face-down card by its previously recorded GUID. Confirm the object is marked redacted
   and does not contain `name`, `description`, `tags`, `state_id`, `value`, or `rotation_value`.
   Search the complete serialized response for all `SECRET_FACE_*` markers and confirm none occur.
6. Call `get_object` with a recorded Hidden Zone GUID and with a nonexistent GUID. Both must return
   `available=false` without distinguishable object details.

## Multiple hands and hand-hiding modes

Restart the Inspector for each view change.

1. With TTS Hands hiding set to **Default/normal**, start `--view player:Blue`. Confirm both Blue
   hand zones are represented and Red hand objects are omitted.
2. Start `--view public` again. Confirm cards from both Blue hand zones and Red's hand are omitted.
3. Set TTS Hands hiding to **Reverse**, then start `--view player:Blue`. Confirm Blue's own hand
   objects are omitted and Red's hand objects are visible, matching TTS reverse-hand behavior.
4. Set TTS Hands hiding to **Disabled**, then start `--view player:Blue`. Confirm both Blue and Red
   hand objects are visible.
5. Restore TTS Hands hiding to its normal/default setting before continuing.

## Write authorization and visibility denial

Start write-enabled public mode:

```bash
npx @modelcontextprotocol/inspector node dist/index.js --view public --allow-write
```

1. List tools and confirm the six mutation tools are now present.
2. Use visible objects to move the pawn, flip the public card, roll the die, shuffle the deck, and
   deal one card to a valid hand index. Confirm locked, held, and non-interactable objects are
   rejected.
3. Using the GUID recorded before hiding the pawn, call `move_object` and `flip_object`. Both must
   fail with `ACTION_REJECTED: object is not available`.
4. Using the hidden die GUID, call `roll_object`; using the hidden deck GUID, call `shuffle_object`
   and `deal_cards`. All must return the same unavailable rejection without revealing type, lock
   state, quantity, or other object details.
5. Try the same applicable calls with a nonexistent six-character GUID. Confirm its error is
   indistinguishable from the hidden-object error.
6. Call `get_object_buttons` for the trusted scripted object. Confirm callback names and Lua code
   are absent, then call `press_object_button` with one returned enabled index. Verify the object's
   own callback runs, including when its function owner is the object rather than Global.
7. Confirm an unknown or disabled button index is rejected, and that shuffling and dealing never
   return contained card names or order.

Repeat one hidden-object denial in `--view player:Blue --allow-write`. Also place a known card in
Red's hand under normal hand hiding and confirm Blue's view cannot mutate it by GUID.

## Timeout semantics and cleanup

1. During a slow physical move, observe that `settled=false` may be returned while the object
   continues moving. Do not retry the mutation automatically.
2. If practical in a disposable test, interrupt the callback path after dispatch and verify a
   timeout is treated as ambiguous: inspect the table before deciding whether to repeat any action.
3. Close the server and verify port `39998` becomes available to the normal editor again.

Record the TTS version, operating system, Node version, and pass/fail result for release notes. A
fake TTS test run does not replace this manual matrix.
