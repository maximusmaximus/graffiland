import React from 'react';
import InfoTip from './InfoTip.jsx';
import { classifySceneError } from './SceneErrorBoundary.jsx';
import XeroIcon from './XeroIcon.jsx';

const stopEvent = (e) => {
  e.stopPropagation();
};

export default function WebglPausedInlineNotice({
  errorMessage = '',
  title = '3D Preview Paused',
  summary = '',
  compact = false,
  showRefresh = false,
  onRetry = null,
  onDismiss = null,
  onRefreshPage = null,
  testId = 'webgl-paused-inline-notice'
}) {
  const copy = classifySceneError(errorMessage);
  const displaySummary = summary || copy.summary;

  const handleRefresh = (e) => {
    e.stopPropagation();
    if (typeof onRefreshPage === 'function') {
      onRefreshPage();
      return;
    }
    try {
      window.location?.reload?.();
    } catch {
      // ignore in restricted environments
    }
  };

  if (compact) {
    return (
      <div
        className="webgl-paused-compact-pill"
        data-testid={testId}
        role="status"
        onPointerDown={stopEvent}
        onPointerUp={stopEvent}
        onMouseDown={stopEvent}
        onClick={stopEvent}
      >
        <span className="webgl-paused-compact-label">
          <XeroIcon emoji="⚠️" size={12} /> 3D paused
        </span>
        <InfoTip
          title={copy.techHeading}
          mode="popover"
          className="scene-error-info-tip"
        >
          <div className="scene-error-tech-body">
            <p>{copy.techSummary}</p>
            <p>{copy.techTip}</p>
            <div className="scene-error-tech-block">
              <span className="scene-error-tech-label">Technical detail</span>
              <code
                className="scene-error-tech-code"
                data-testid={`${testId}-tech-details`}
              >
                {copy.technicalMessage}
              </code>
            </div>
          </div>
        </InfoTip>
        {typeof onRetry === 'function' && (
          <button
            type="button"
            className="webgl-paused-compact-retry"
            data-testid={`${testId}-retry-btn`}
            onClick={(e) => {
              e.stopPropagation();
              onRetry();
            }}
          >
            Retry
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className="webgl-paused-inline-wrap"
      data-testid={testId}
      role="status"
    >
      <div
        className="webgl-paused-inline-card"
        onPointerDown={stopEvent}
        onPointerUp={stopEvent}
        onMouseDown={stopEvent}
        onClick={stopEvent}
      >
        <div className="webgl-paused-inline-head">
          <div className="scene-error-title-group">
            <XeroIcon emoji="⚠️" size={16} />
            <span className="webgl-paused-inline-title">{title}</span>
            <InfoTip
              title={copy.techHeading}
              mode="popover"
              className="scene-error-info-tip"
            >
              <div className="scene-error-tech-body">
                <p>{copy.techSummary}</p>
                <p>{copy.techTip}</p>
                <div className="scene-error-tech-block">
                  <span className="scene-error-tech-label">Technical detail</span>
                  <code
                    className="scene-error-tech-code"
                    data-testid={`${testId}-tech-details`}
                  >
                    {copy.technicalMessage}
                  </code>
                </div>
              </div>
            </InfoTip>
          </div>
          {typeof onDismiss === 'function' && (
            <button
              type="button"
              className="webgl-paused-inline-close"
              data-testid={`${testId}-dismiss-btn`}
              aria-label="Hide 3D paused notice"
              title="Hide notice"
              onClick={(e) => {
                e.stopPropagation();
                onDismiss();
              }}
            >
              ✕
            </button>
          )}
        </div>

        <p className="webgl-paused-inline-summary">{displaySummary}</p>

        <div className="webgl-paused-inline-actions">
          {typeof onRetry === 'function' && (
            <button
              type="button"
              className="btn btn-xs btn-primary"
              data-testid={`${testId}-retry-btn`}
              onClick={(e) => {
                e.stopPropagation();
                onRetry();
              }}
            >
              <XeroIcon emoji="🔄" size={13} /> Try Again
            </button>
          )}
          {showRefresh && (
            <button
              type="button"
              className="btn btn-xs"
              data-testid={`${testId}-refresh-btn`}
              onClick={handleRefresh}
            >
              ↻ Refresh
            </button>
          )}
          {typeof onDismiss === 'function' && (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              data-testid={`${testId}-hide-btn`}
              onClick={(e) => {
                e.stopPropagation();
                onDismiss();
              }}
            >
              Hide
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
