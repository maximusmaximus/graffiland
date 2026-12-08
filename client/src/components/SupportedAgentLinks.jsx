import React from 'react';

export const SUPPORTED_AI_AGENTS = Object.freeze([
  Object.freeze({ name: 'Claude', url: 'https://claude.ai' }),
  Object.freeze({ name: 'Cursor', url: 'https://cursor.com' }),
  Object.freeze({ name: 'OpenClaw', url: 'https://openclaw.ai' }),
  Object.freeze({ name: 'GrokBot', url: 'https://grok.com' }),
  Object.freeze({ name: 'Hermes Agent', url: 'https://hermes-agent.nousresearch.com' }),
  Object.freeze({ name: 'Antigravity', url: 'https://antigravity.google' }),
  Object.freeze({ name: 'ChatGPT', url: 'https://chatgpt.com' }),
  Object.freeze({ name: 'Windsurf', url: 'https://windsurf.com' })
]);

export const MCP_CLIENTS_DIRECTORY_URL = 'https://modelcontextprotocol.io/clients';

/**
 * Renders clickable external links to supported MCP-compatible AI agents/clients.
 * Stops click propagation so inline links work cleanly inside expandable cards and InfoTips.
 */
export default function SupportedAgentLinks({
  agents = SUPPORTED_AI_AGENTS,
  includeMoreLink = true,
  moreLabel = 'other MCP clients',
  className = ''
}) {
  const list = Array.isArray(agents) ? agents : SUPPORTED_AI_AGENTS;
  const stopProp = (e) => {
    e.stopPropagation();
  };

  return (
    <span className={`agent-client-links${className ? ` ${className}` : ''}`}>
      {list.map((agent, idx) => {
        const isLastAgent = idx === list.length - 1;
        let sep = '';
        if (idx > 0) {
          sep = !includeMoreLink && isLastAgent
            ? (list.length === 2 ? ' or ' : ', or ')
            : ', ';
        }
        return (
          <React.Fragment key={agent.name}>
            {sep}
            <a
              href={agent.url}
              target="_blank"
              rel="noopener noreferrer"
              className="agent-client-inline-link"
              onClick={stopProp}
            >
              {agent.name}
            </a>
          </React.Fragment>
        );
      })}
      {includeMoreLink && (
        <>
          {list.length > 0 ? (list.length === 1 ? ' or ' : ', or ') : ''}
          <a
            href={MCP_CLIENTS_DIRECTORY_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="agent-client-inline-link"
            onClick={stopProp}
          >
            {moreLabel}
          </a>
        </>
      )}
    </span>
  );
}
