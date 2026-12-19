# Install PriorSeal Verified Action

PriorSeal Verified Action is distributed as an Agent Plugin package containing a portable skill and the remote PriorSeal MCP connection. It guides an Agent through bounded authorization, principal signing in the host wallet, integrator-owned execution, observation, and receipt review. The package does not contain a wallet or submit transactions.

The MCP service is hosted by PriorSeal at `https://priorseal.xyz/mcp` using Streamable HTTP. Installing the package does not deploy a server.

The same remote endpoint is listed in the public MCP Registry under two active names: `io.github.imokokok/priorseal` (current 0.2.1) and `xyz.priorseal/priorseal` (current 1.0.1). Both are published entries for the same service, with independent version lines. Use the entry your client already trusts, and check the Registry for the latest published version before pinning one.

## Codex and ChatGPT desktop

With the Codex CLI installed, add PriorSeal's repository marketplace:

```bash
codex plugin marketplace add imokokok/PriorSeal --ref main
```

Then open the Plugins Directory in the ChatGPT desktop app, choose the **PriorSeal** marketplace, and install **PriorSeal Verified Action**. On the first accept or observe operation, the host opens PriorSeal's OAuth page. Connect an EVM or Solana wallet and sign the displayed one-time login message. That signature creates or opens a PriorSeal service account; it never authorizes an onchain action. The OAuth access token stays in the host's credential store.

New accounts start at **0 service credits**. PriorSeal does not grant free credits or charge a wallet automatically. Acceptance and observation require the configured service credits; the current production Standard Action pack is 12 credits for $0.12 through x402. The account and service credit purchase are separate from the user's transaction authorization. Use an x402-capable payment client with the connected account's OAuth token to acquire credits; the public plugin itself does not initiate a payment or transaction. Read-only capability discovery, action preparation, and receipt verification remain available without credits.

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

If the client supports MCP OAuth, connect the wallet through PriorSeal's hosted authorization page and keep the returned token in the client's protected credential store. Do not copy a token into a skill, committed configuration, or prompt. Custom clients can continue to use the legacy `x-priorseal-agent-key` header when an operator has issued one. Every `priorseal_accept_authorization` and `priorseal_observe_execution` call must include a unique `idempotencyKey`; reuse it only when retrying that same logical operation.

Clients differ in how they configure remote MCP and OAuth. Check that the chosen client supports remote Streamable HTTP and OAuth authorization-code flow with S256 PKCE before using metered operations. Read-only discovery and preparation can be used before connecting a wallet.

## What the Agent does

1. Reads live PriorSeal capabilities and prepares an exact supported action.
2. Shows the bounded intent and evidence mode to the principal, then waits for the host wallet to collect an explicit signature.
3. Records the signed authorization with PriorSeal.
4. Lets the integrator's own executor enforce its submission gate and submit the exact signed action.
5. Asks PriorSeal to observe the already-submitted transaction, then retrieves and independently reviews the receipt and evidence.

Acceptance and observation persist state and may consume configured Agent credits. The principal's signature is the action's authorization; any PriorSeal service charge pays only for the PriorSeal service. The Agent runtime owns policy enforcement, wallet signing, transaction construction, and broadcast.

This repository includes a portable, self-installable Agent Plugin package. Public directory availability depends on OpenAI's review and a separate publication step. The package includes no Bankr `PreparedAction` adapter. To learn more about package structure and current host-specific installation behavior, see the [Agent Plugin format](https://developers.openai.com/plugins/build/plugins) and [Agent Skills installer](https://github.com/vercel-labs/skills).
