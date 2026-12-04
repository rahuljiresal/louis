# Agent access

Sign in to Yoto in Louis, then enable **Agent access** in settings. On self-hosted Louis, complete the additional Yoto sign-in in the popup to authorize the server. On desktop, agent access uses the connected desktop session. Create an agent token and configure it as a Bearer token for the displayed MCP endpoint. Each Yoto account has its own agent token; any browser signed in to that account can manage it.

The tools can search YouTube Music, list and inspect playlists, create a playlist, add tracks, rename a playlist, and check save-job status. Poll the job until it completes before using a playlist. Revoking a token stops its agent from accessing Louis; revoke an active token before creating another.

Playlist writes are locked only during active mutations in a single Louis process. An editor with a stale draft can overwrite later changes; reload it before saving after another client edits the playlist.
