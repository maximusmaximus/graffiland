import React from 'react';
import {
  MCP_CLIENTS_DIRECTORY_URL,
  SUPPORTED_AI_AGENTS
} from '../../../shared/supportedAiAgents.mjs';

export { MCP_CLIENTS_DIRECTORY_URL, SUPPORTED_AI_AGENTS };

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
