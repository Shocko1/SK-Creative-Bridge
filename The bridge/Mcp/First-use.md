# First connection to SK

Run this checklist for the current client only. Reading a folder gives the agent instructions. Loading a server is a separate client capability. Connect once per permitted workspace, or reuse an existing registration. The same local server works independently of any specific assistant.

1. Try the client's live **sk / adobe_state** with the relevant app. A valid result means the chat reached SK. A disconnected Adobe application is a separate status. Skip configuration entirely on a successful call.
2. If the four tools are missing, check the client's own list of servers and the workspace actually open in its UI. Follow the client and user's trust rules. Point the helper at that workspace, even when the toolbox and job live elsewhere. Check the current client only.
3. For a missing entry and an authorized workspace, add it once with the helper. Leave disabled and conflicting entries alone. Preserve other clients, access rules, and all existing configuration. Never commit a local machine path to a shared repository.
4. Use the client's Reload or Restart feature if necessary. If consent is required, tell the user where the client is asking. Repeat **adobe_state from this chat**. An independent probe cannot add tools to a running chat.
5. Start the first work update with the actual outcome, in the user's language. Distinguish the SK connection from each Adobe host. When chat tools are unavailable, report the concrete cause, any reload or trust step, and use the CLI if available. Keep the same operationId after any interruption.

## Upgrade check

Compare `client.version` in `adobe_state` with [package.json](package.json). The server process in an existing chat may predate an upgrade. An absent client identity, a catalog mismatch or `client.reconnect: true` warrants a fresh local probe and a reload of the existing SK connection in the client. Keep the registration. Do not install another entry. If the chat cannot reload, report the older connection and use the installed CLI for new features until a fresh chat can verify them. Establish current operation status before handing off.

## Windows helper

Set the two variables to match the active workspace and host. Use one of codex, claude, or antigravity. Run in PowerShell.

~~~powershell
$workspace = (Get-Location).Path  # Only if this is the client's open workspace
$client = 'claude'
$python = '<path-to-repo>\Tools\In use\Python\python.exe'
$link = '<path-to-repo>\The bridge\Mcp\client_link.py'
& $python -I -B $link $client --workspace $workspace --verify
~~~

The default check only reads configuration. A verified local probe launches a disposable server, lists its four tools and asks for marker help. If linked is true, skip installation. When missing and authorized, run once.

~~~powershell
& $python -I -B $link $client --workspace $workspace --apply --verify
~~~

| Host | Workspace entry and client step |
| --- | --- |
| [Codex](https://developers.openai.com/codex/mcp/) | .codex/config.toml in a trusted project. Reuse a working user-level sk entry if present. Check the MCP list in the client. |
| [Claude Code](https://code.claude.com/docs/en/mcp) | .mcp.json at the project root. Check /mcp for existing local or user entries before adding one. Project servers may need approval. |
| [Antigravity](https://antigravity.google/docs/mcp/) | .agents/mcp_config.json in a trusted workspace. Check MCP Servers and Restart when needed. |
| Another local client | Use the equivalent standard input/output (stdio) descriptor below. Follow the client's own format and trust workflow. |

~~~powershell
& $python -I -B $link generic --verify
~~~

Use the returned command and single argument literally, including spaces. Run Node and the server as the current user. The client manages the child process and talks over stdio. No address, public port, scheduled task or permanent background service is needed. The Adobe adapters use separate authenticated local connections. Never copy their tokens into a client config.

The helper checks only the appropriate server maps. It refuses malformed files, duplicate JSON keys, linked files and conflicting sk entries. A user's choice to disable the server takes priority. Only the explicit apply option writes to the selected workspace.
