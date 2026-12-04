# Agent access (MCP)

Louis offers an optional Streamable HTTP MCP endpoint at `/mcp`. It supports multiple household Yoto accounts: each agent token selects one separately connected account. Agents never receive Yoto tokens. Only connect trusted agents: a token allows its holder to read and change that account's playlists.

1. Ensure Louis has a configured Yoto client ID and callback URL, then open **Settings → Advanced → Agent access**.
2. Check **Agent access**. On desktop, it uses the Yoto account already connected to Louis, sharing its server-side session. On a self-hosted server, sign in to Yoto in the separate window. The browser must be signed in to the same Yoto account. Turning off agent access disconnects the agent and revokes its token.
3. Choose **Create agent token** and copy it immediately. Configure your MCP client with the Louis endpoint, for example `http://louis.local:4000/mcp`, and the header `Authorization: Bearer <token>`. Client configuration formats vary; use your client's secret store where available. This requires an MCP client that supports a static Bearer header; clients requiring MCP OAuth discovery are not yet supported.
4. For a different household member, connect their Yoto account in their own browser profile and create their own token. Both agents use the same endpoint. Any browser signed in to the same Yoto account can manage that account’s agent access. Creating a replacement token revokes the previous token for that account; **Revoke agent token** disables it. Disconnecting an agent account removes its stored Yoto session and token mapping; it does not sign that account out of the normal browser flow. Already-started jobs may continue.

The `search_music`, `search_icons`, `list_playlists`, `get_playlist`, `create_playlist`, `add_track`, `edit_track`, `edit_playlist`, and `get_save_job` tools let an agent find and upload recordings and edit artwork. `create_playlist` and `add_track` accept either the existing `urls` array or a `tracks` array of `{url, icon?}`. An icon is `{mediaId}` from Yoto's public or user icon library, `{yotoiconsId}` returned by `search_icons`, `{url}` for a public HTTPS image, `{imageBase64}` for PNG/JPEG/WebP/GIF bytes, or `{pngBase64}` for PNG bytes (maximum 512 KB). Louis uploads supplied images and community icons into that Yoto account with automatic 16×16 conversion before starting a save. For existing tracks, call `get_playlist` for `chapterKey` and `trackKey`, then `edit_track`.

Use `edit_playlist` to rename a playlist and/or change its cover. Both it and `create_playlist` accept `cover: {type: "generated"}` with optional `style`, `seed`, and `backgroundColor`, a public HTTPS image with `cover: {type: "url", url: "https://..."}`, `cover: {type: "image", base64: "..."}` with PNG/JPEG/WebP/GIF bytes, or `cover: {type: "png", base64: "..."}` with PNG bytes (maximum 1.5 MB). Non-PNG images use ffmpeg for conversion. For animated images, set optional zero-based `frame` (0–300); it defaults to the first frame. URL downloads reject private network addresses, nonstandard ports, and redirects. A requested icon or cover that fails to upload causes the tool to report an error rather than silently omitting it; uploads made before a later error may remain in the account's media library. The agent must research the source card and choose matching recordings itself. Create and add start a background job: only a `complete` status means upload finished. For uncertain creation failures, check the playlist library before retrying. Jobs are kept in memory and disappear on restart. Link physical Make Your Own cards in the Yoto app.

## Persistence

Louis stores Yoto sessions and hashes of agent tokens in `accounts.json` under `LOUIS_AGENT_DATA_DIR`. These Yoto sessions are sensitive and allow access to the linked accounts; protect backups and the directory. Louis writes the file with restrictive permissions. The desktop default is its application-data directory's `agent-access` folder. A desktop-linked agent references the existing desktop Yoto session instead of storing a duplicate token. Native Node defaults to `$XDG_DATA_HOME/louis/agent-access`, or `~/.local/share/louis/agent-access`, and can override it with `LOUIS_AGENT_DATA_DIR`. Self-hosted browser sessions are not migrated automatically.

The included Docker Compose file persists `/data/agent-access` in a dedicated volume. The Home Assistant add-on uses its persistent `/data` directory. For other Docker setups, mount `/data/agent-access` or set `LOUIS_AGENT_DATA_DIR` to another persistent mounted location; recreating a container without persistent storage loses connections and requires each user to reconnect and issue a new agent token. Back up and restore the directory as a unit. An old backup may contain a refresh token that Yoto has already rotated, requiring reconnection.

The MCP endpoint is available only to clients with a valid token, but agent tokens are bearer credentials. Protect the transport on untrusted networks, for example with HTTPS, and revoke a token if it is exposed. Louis runs as a single instance; the file store and in-memory save jobs are not designed for multiple server processes sharing a volume.

## Repeat the local artwork simulation

With Postman CLI 1.70+ and a Node release supporting `NODE_USE_ENV_PROXY`, build Louis and run:

```bash
npm run build
LOUIS_TEST_ARTWORK_SIMULATION=1 NODE_USE_ENV_PROXY=1 NO_PROXY=127.0.0.1,localhost \
  postman simulation run postman/simulations/louis-artwork/louis-artwork.sim.yaml \
  --proxy --no-history --lift 'node --experimental-strip-types --test mcp/artwork.sim.test.mjs'
```

The test uses simulated Yoto, YouTube metadata and yotoicons.com responses and a locally generated audio fixture; it does not verify live provider behavior. The mock and its assumptions are recorded under `postman/`.

The simulation also checks that an agent save blocks competing browser saves and edits with HTTP 409, and that editing one track's icon leaves other tracks in the chapter unchanged. These locks coordinate writes within a single Louis process; edits made directly in Yoto or through another Louis instance are not covered. An open editor does not hold a lock, and the current save flow does not detect every stale draft: reload the playlist after another client changes it before saving.
