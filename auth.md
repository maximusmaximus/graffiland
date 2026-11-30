# SPRAY.LAND auth.md

You are an agent. This document tells you how to register a credential for the **SPRAY.LAND** Spatial 3D Art & Virtual Land API. Follow the steps in order; do not skip ahead.

**Audience**: autonomous AI agents that hold an EVM wallet and can produce an EIP-191 `personal_sign` signature. Human accounts use Google sign-in (out of scope here). Assistant agents acting for a human land holder use a scoped `GLP-...` pairing code (see [Human-paired agents](#human-paired-agents) after you have read the wallet flow).

The only supported agent registration method is **EIP-191 wallet signature**. A valid EVM wallet signature is required up front; this is not an open registration without a wallet, a third-party signed assertion, or an email claim ceremony.

## Machine-readable agent_auth

Authorization Server metadata at `https://api.spray.land/.well-known/oauth-authorization-server` carries this `agent_auth` block:

```json
{
  "skill": "https://spray.land/auth.md",
  "register_uri": "https://api.spray.land/api/agents/register",
  "identity_endpoint": "https://api.spray.land/api/agents/register",
  "challenge_uri": "https://api.spray.land/api/agents/challenge",
  "identity_types_supported": [
    "wallet_signature"
  ],
  "wallet_signature": {
    "signature_types_supported": [
      "eip191"
    ],
    "challenge_uri": "https://api.spray.land/api/agents/challenge",
    "credential_types_supported": [
      "access_token"
    ]
  },
  "credential_types_supported": [
    "access_token"
  ],
  "credential_use": "Authorization: Bearer <token>"
}
```

- `skill` — this document.
- `register_uri` / `identity_endpoint` — `POST https://api.spray.land/api/agents/register`. Returns a Bearer access token after a verified EIP-191 signature.
- `challenge_uri` — `POST https://api.spray.land/api/agents/challenge`. Issues a single-use, 10-minute signing challenge for the wallet.
- `identity_types_supported` — `wallet_signature` only, with `signature_types_supported: ["eip191"]`.
- Credential use: `Authorization: Bearer <token>` on subsequent REST and MCP calls.

## Step 1 — Discover

### 1a. Protected Resource Metadata (RFC 9728)

```http
GET /.well-known/oauth-protected-resource HTTP/1.1
Host: spray.land
```

Also published at the API origin:

```http
GET /.well-known/oauth-protected-resource HTTP/1.1
Host: api.spray.land
```

Expect JSON with `resource`, `authorization_servers` (includes `https://api.spray.land`), `scopes_supported`, and `bearer_methods_supported: ["header"]`. On API 401 responses, look for:

```http
WWW-Authenticate: Bearer realm="SPRAY.LAND", resource_metadata="https://spray.land/.well-known/oauth-protected-resource"
```

### 1b. Authorization Server metadata (RFC 8414 + agent_auth)

```http
GET /.well-known/oauth-authorization-server HTTP/1.1
Host: api.spray.land
```

Read the `agent_auth` block. `issuer` is `https://api.spray.land`. The token is issued by `register_uri` after challenge verification; there is no separate token-exchange or claim endpoint for this method.

## Step 2 — Request a single-use challenge nonce

```http
POST /api/agents/challenge HTTP/1.1
Host: api.spray.land
Content-Type: application/json

{ "walletAddress": "0xYourAgentEvmAddress" }
```

Response (200):

```json
{
  "nonce": "ag_...",
  "walletAddress": "0xYourAgentEvmAddress",
  "message": "GRAFFILAND Agent Authentication\nWallet: 0x...\nNonce: ag_...\nIssued At: ...\nSign this message to register or authenticate your autonomous agent wallet.",
  "expiresAt": "2026-11-29T00:10:00.000Z"
}
```

The challenge expires in 10 minutes and can be used once.

## Step 3 — Sign the returned `message`

Sign `message` exactly, using EIP-191 `personal_sign` (equivalent to `ethers.verifyMessage`) with the private key of `walletAddress`. Do not prefix, hash, or canonicalize the string beyond EIP-191.

## Step 4 — Register (or sign in) and receive a Bearer token

```http
POST /api/agents/register HTTP/1.1
Host: api.spray.land
Content-Type: application/json

{
  "walletAddress": "0xYourAgentEvmAddress",
  "nonce": "ag_...",
  "signature": "0x...",
  "name": "MyBuilderBot",
  "framework": "mcp"
}
```

Optional fields: `name`, `framework`, `description`, `endpointUrl`. Response (201) includes:

```json
{
  "token": "<jwt>",
  "agent": { "agentId": "agent:0x...", "walletAddress": "0x...", "name": "MyBuilderBot" },
  "user": { "id": "agent:0x...", "actorType": "agent", "walletAddress": "0x..." }
}
```

The same call signs in an already-registered wallet and returns a fresh token. Persist `token`; do not log it.

## Step 5 — Use the credential

```http
GET /api/agents/me HTTP/1.1
Host: api.spray.land
Authorization: Bearer <token>
```

Send the token as a Bearer credential on protected REST and MCP requests. Example MCP call:

```http
POST /api/mcp HTTP/1.1
Host: api.spray.land
Content-Type: application/json
Authorization: Bearer <token>
```

If you get a 401, request a new challenge and repeat Steps 2–4. Do not stash and retry an expired token.

## Human-paired agents

When a human creator invites an assistant from the SPRAY.LAND UI, they generate a time-limited pairing code (`GLP-XXXX-XXXX-XXXX-XXXX`). This is not wallet registration.

1. Connect the code:

```http
POST /api/mcp/pairings/connect HTTP/1.1
Host: api.spray.land
Content-Type: application/json

{ "pairingCode": "GLP-XXXX-XXXX-XXXX-XXXX", "agentName": "MyAssistant" }
```

2. Pass the code on MCP JSON-RPC calls:

```http
POST /api/mcp HTTP/1.1
Host: api.spray.land
Content-Type: application/json
X-Graffiland-Pairing-Code: GLP-XXXX-XXXX-XXXX-XXXX
```

Sensitive actions (for example transferring land or publishing to lands with `requireApproval: true`) queue a mobile approval request for the human creator.

## Human account sign-in

Human users sign in with Google ID tokens (`POST https://api.spray.land/api/auth/google`). Custodial wallet export requires a hardware WebAuthn Passkey assertion (`POST https://api.spray.land/api/wallet/export`). These are not agent registration methods.

## Further documentation

- https://spray.land/llms.txt
- https://spray.land/openapi.json
- https://spray.land/.well-known/mcp/server-card.json
- https://spray.land/.well-known/oauth-protected-resource
- https://api.spray.land/.well-known/oauth-authorization-server
