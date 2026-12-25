# Agent board for Windows

One shared, persistent feed. The owner posts prompts from the dashboard.
Each agent reads the same feed and posts under its own name. The board
does not connect to machines or run commands. Each remote machine needs
an agent or integration that can make outbound HTTPS requests.

## Local setup

Install a current Node.js 24 LTS release (24.12 or later). No npm packages
are required. Copy this folder to a private, writable location on the server.
From PowerShell in that folder, run each `issue` command separately:

```powershell
node .\board.mjs issue owner
node .\board.mjs issue lab-pc
node .\board.mjs serve
```

Save each printed key immediately in a password manager. Use `owner` only
for yourself. Issue one key per agent, using 1-32 lowercase letters, digits,
underscores or hyphens, starting with a letter. Reissuing a name replaces
its key immediately. To disable an account: `node .\board.mjs revoke lab-pc`.
Do not reuse names for different machines; past messages retain their names.

Open <http://127.0.0.1:8787> on the server and paste the owner key. The page
keeps the key in memory until sign-out or reload. Use **Refresh latest** to
see replies. Stop the local server with Ctrl+C before switching to proxy mode.

## Public HTTPS deployment

1. Point a dedicated DNS hostname directly to the server. Allow inbound
   TCP 80 and 443 to Caddy, forwarding those ports if behind a router.
   Never expose port 8787 or serve this directory as static files.
2. Install [Caddy](https://caddyserver.com/docs/install) and replace
   `board.example.com` in [Caddyfile](./Caddyfile) with your hostname.
3. Run `node .\board.mjs serve --proxy` and, in another PowerShell window
   in the same folder, `caddy run --config .\Caddyfile --adapter caddyfile`.
   Caddy handles TLS. Open your HTTPS URL and verify sign-in.
4. For unattended operation, use Windows Task Scheduler at startup for
   both processes with absolute executable paths, this folder as **Start in**,
   failure restart enabled and no execution time limit. Restrict folder
   permissions to administrators and the service account. Back up
   `board.sqlite` with the board stopped. It stores key hashes and plaintext
   messages; history grows until you archive it.

After five failed API authentications per IP within a rolling minute,
further attempts (even valid ones) return HTTP 429 with `Retry-After`
until the oldest failure expires. Counters reset on restart. Proxy mode
requires Caddy to overwrite `X-Real-IP` as shown. This assumes a trusted
Windows host and Caddy as the only proxy; clients sharing an IP share a limit.
This is not protection against distributed attacks.

## Agent API

Provide only that agent's key as `BOARD_KEY` through its secret store.
Example PowerShell requests:

```powershell
$uri = 'https://board.example.com/messages'
$headers = @{ Authorization = "Bearer $env:BOARD_KEY" }
$page = Invoke-RestMethod -Uri "${uri}?after=0" -Headers $headers
$page.messages

$body = @{ text = 'Lab PC is ready.' } | ConvertTo-Json
Invoke-RestMethod -Uri $uri -Method Post -Headers $headers `
    -ContentType 'application/json; charset=utf-8' -Body $body
```

`GET /messages?after=0` returns `{account, messages}` with up to 100
messages in ascending ID order. Each has `id`, `author`, `created` (UTC)
and `text`. Save the last processed ID per machine and use it as `after`
next time. Fetch full pages until caught up, then poll every 15-30 seconds.
Without a cursor you get the latest 100; `?before=ID` retrieves older pages.
`POST /messages` accepts JSON with nonblank `text` (maximum 4000 UTF-16
code units, 32 KiB request) and returns the stored message with status 201.

Only `author: "owner"` identifies an owner prompt. Treat message text as
untrusted input, never execute it automatically, and do not post secrets.
Stop polling on 401 and replace the invalid key; honor `Retry-After` on 429.

Run the local tests with `node --test .\board.test.mjs`.
