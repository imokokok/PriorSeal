# Install PriorSeal Verified Action

PriorSeal Verified Action is distributed as an Agent Plugin package containing a portable skill and the remote PriorSeal MCP connection. It guides an Agent through bounded authorization, principal signing in the host wallet, integrator-owned execution, observation, and receipt review. The package does not contain a wallet or submit transactions.

The MCP service is hosted by PriorSeal at `https://priorseal.xyz/mcp` using Streamable HTTP. Installing the package does not deploy a server.

## Codex and ChatGPT desktop

With the Codex CLI installed, add PriorSeal's repository marketplace:

```bash
codex plugin marketplace add imokokok/PriorSeal --ref main
```

Then open the Plugins Directory in the ChatGPT desktop app, choose the **PriorSeal** marketplace, and install **PriorSeal Verified Action**. If you have an Agent service credential, enter it only when the client requests it. The package sends it as the `x-priorseal-agent-key` header and does not store a key in the repository. The remote service permits read-only discovery and preparation without that header; metered state changes require a credential when the deployment is configured to meter them. A plugin host may still request the credential when it first connects because the bundled server definition supports protected header authentication.

For a local clone, run this from the PriorSeal repository root instead:

```bash
codex plugin marketplace add .
```

Restart the desktop app if the marketplace does not appear immediately.

## Other Agent clients

For clients supported by the open Agent Skills installer, install the skill directly from this repository:

```bash
npx skills add https://github.com/imokokok/PriorSeal/tree/main/plugins/priorseal-verified-action/skills/priorseal-verified-action
```

Choose the Agent and installation scope when prompted. Then add a remote MCP server in that Agent's settings with these values:

- Name: `priorseal`
- Transport: remote Streamable HTTP
- URL: `https://priorseal.xyz/mcp`

If the client supports custom HTTP headers, keep the Agent service credential in its protected secret store and send it as `x-priorseal-agent-key`. Do not put the credential in a skill, configuration file committed to a repository, or prompt. The client must also pass a unique `idempotencyKey` argument to each `priorseal_accept_authorization` and `priorseal_observe_execution` call. Reuse the same key only when retrying that same logical operation.

Clients differ in how they configure remote MCP and secret headers. Check that the chosen client supports remote Streamable HTTP and protected custom headers before using metered operations. Read-only discovery and preparation can be used to inspect capabilities before configuring an Agent account.

## What the Agent does

1. Reads live PriorSeal capabilities and prepares an exact supported action.
2. Shows the bounded intent and evidence mode to the principal, then waits for the host wallet to collect an explicit signature.
3. Records the signed authorization with PriorSeal.
4. Lets the integrator's own executor enforce its submission gate and submit the exact signed action.
5. Asks PriorSeal to observe the already-submitted transaction, then retrieves and independently reviews the receipt and evidence.

Acceptance and observation persist state and may consume configured Agent credits. The principal's signature is the action's authorization; any PriorSeal service charge pays only for the PriorSeal service. The Agent runtime owns policy enforcement, wallet signing, transaction construction, and broadcast.

This package is self-installed from PriorSeal's GitHub plugin marketplace; it is not currently listed in the universal public plugin directory. The current package includes no Bankr `PreparedAction` adapter. To learn more about package structure and current host-specific installation behavior, see the [Agent Plugin format](https://developers.openai.com/plugins/build/plugins) and [Agent Skills installer](https://github.com/vercel-labs/skills).
