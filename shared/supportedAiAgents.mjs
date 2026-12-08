// @ts-check

/**
 * Canonical list of MCP-compatible AI agents, editors, and CLI clients linked across
 * SPRAY.LAND pairing UI, the public /status/ "For Agents" drawer, and documentation.
 *
 * @typedef {{ readonly name: string, readonly url: string }} SupportedAiAgent
 */

/** @type {readonly SupportedAiAgent[]} */
export const SUPPORTED_AI_AGENTS = Object.freeze([
  Object.freeze({ name: 'Claude', url: 'https://claude.ai' }),
  Object.freeze({ name: 'Cursor', url: 'https://cursor.com' }),
  Object.freeze({ name: 'OpenClaw', url: 'https://openclaw.ai' }),
  Object.freeze({ name: 'GrokBot', url: 'https://grok.com/product/bot' }),
  Object.freeze({ name: 'Hermes Agent', url: 'https://hermes-agent.nousresearch.com' }),
  Object.freeze({ name: 'Antigravity', url: 'https://antigravity.google' }),
  Object.freeze({ name: 'ChatGPT', url: 'https://chatgpt.com' }),
  Object.freeze({ name: 'Windsurf', url: 'https://windsurf.com' }),
  Object.freeze({ name: 'Gemini CLI', url: 'https://geminicli.com' }),
  Object.freeze({ name: 'Codex CLI', url: 'https://github.com/openai/codex' }),
  Object.freeze({ name: 'Cline', url: 'https://cline.bot' }),
  Object.freeze({ name: 'VS Code Copilot', url: 'https://code.visualstudio.com/docs/agents/overview' })
]);

export const MCP_CLIENTS_DIRECTORY_URL = 'https://modelcontextprotocol.io/clients';
