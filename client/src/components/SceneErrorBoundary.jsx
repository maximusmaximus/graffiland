import React from 'react';
import InfoTip from './InfoTip.jsx';
import XeroIcon from './XeroIcon.jsx';

export function classifySceneError(rawMessage = '') {
  const technicalMessage = String(rawMessage || '').trim() || '3D graphics renderer unavailable.';
  const isWebglContextIssue = /webgl|context|gpu|shader|renderer/i.test(technicalMessage);

  if (isWebglContextIssue) {
    return {
      isWebglContextIssue: true,
      title: '3D View Paused',
      summary: 'Your device paused 3D graphics to free up memory. Your work is safe.',
      hint: 'Try again, open the map, or close this notice to keep going.',
      techHeading: 'Why 3D graphics paused',
      techSummary:
        'Mobile browsers limit how many live 3D (WebGL) graphics sessions can run at once across open tabs, and may pause 3D when memory is tight or after switching apps.',
      techTip:
        'Closing extra browser tabs or refreshing the page frees graphics memory so 3D can start cleanly. Any local drafts remain saved on your device.',
      technicalMessage
    };
  }

  return {
    isWebglContextIssue: false,
    title: '3D View Paused',
    summary: 'The 3D view ran into a quick hiccup. Your work is safe.',
    hint: 'Try again, open the map, or close this notice to keep going.',
    techHeading: 'What happened',
    techSummary:
      'The 3D viewport caught an unexpected rendering error and paused safely so the rest of the app stays usable.',
    techTip:
      'Retrying or refreshing the page usually clears temporary browser glitches. Any local drafts remain saved on your device.',
    technicalMessage
  };
}

export class SceneErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      message: '',
      dismissed: false,
      pillHidden: false,
      autoRetriedAfterSuppress: false
    };
    this.backdropPointerStartedWithTip = false;
    this.handleKeyDown = this.handleKeyDown.bind(this);
    this.handleDismiss = this.handleDismiss.bind(this);
    this.handleRetry = this.handleRetry.bind(this);
    this.handleOpenMap = this.handleOpenMap.bind(this);
    this.handleRefreshPage = this.handleRefreshPage.bind(this);
    this.handleBackdropPointerDown = this.handleBackdropPointerDown.bind(this);
    this.handleBackdropClick = this.handleBackdropClick.bind(this);
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      message: error?.message || '3D graphics renderer unavailable.',
      dismissed: false,
      pillHidden: false
    };
  }

  componentDidCatch(error) {
    if (typeof this.props.onError === 'function') {
      this.props.onError(error);
    }
  }

  componentDidMount() {
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.handleKeyDown);
    }
  }

  componentDidUpdate(prevProps) {
    if (
      prevProps.suppressed &&
      !this.props.suppressed &&
      this.state.hasError &&
      !this.state.autoRetriedAfterSuppress
    ) {
      this.setState({
        hasError: false,
        message: '',
        dismissed: false,
        pillHidden: false,
        autoRetriedAfterSuppress: true
      });
      this.props.onRecover?.();
    }
  }

  componentWillUnmount() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.handleKeyDown);
    }
  }

  handleKeyDown(e) {
    if (
      !this.state.hasError ||
      this.state.dismissed ||
      this.props.suppressed ||
      e.defaultPrevented ||
      e.key !== 'Escape'
    ) {
      return;
    }
    if (typeof document !== 'undefined' && document.querySelector('[data-info-tip-mode]')) {
      return;
    }
    e.preventDefault();
    this.handleDismiss();
  }

  handleDismiss() {
    this.setState({ dismissed: true });
    this.props.onDismiss?.();
  }

  handleRetry() {
    this.setState({
      hasError: false,
      message: '',
      dismissed: false,
      pillHidden: false,
      autoRetriedAfterSuppress: false
    });
    this.props.onRecover?.();
  }

  handleOpenMap() {
    this.setState({ dismissed: true });
    this.props.onOpenMap?.();
  }

  handleRefreshPage() {
    if (typeof this.props.onRefreshPage === 'function') {
      this.props.onRefreshPage();
      return;
    }
    try {
      window.location?.reload?.();
    } catch {
      // ignore in restricted environments
    }
  }

  handleBackdropPointerDown(e) {
    if (e.target !== e.currentTarget) {
      this.backdropPointerStartedWithTip = false;
      return;
    }
    this.backdropPointerStartedWithTip = Boolean(
      typeof document !== 'undefined' && document.querySelector('[data-info-tip-mode]')
    );
  }

  handleBackdropClick(e) {
    if (e.target !== e.currentTarget) return;
    if (this.backdropPointerStartedWithTip) {
      this.backdropPointerStartedWithTip = false;
      return;
    }
    this.handleDismiss();
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.suppressed) {
      return null;
    }

    if (this.state.dismissed) {
      if (this.state.pillHidden) return null;
      return (
        <div
          className={`scene-error-dismissed-pill${
            this.props.scopedToArViewport ? ' is-ar-viewport-recovery' : ''
          }`}
          data-testid="scene-error-dismissed-pill"
          role="status"
        >
          <span className="scene-error-dismissed-text">
            <XeroIcon emoji="⚠️" size={13} /> 3D paused
          </span>
          <button
            type="button"
            className="btn btn-xs btn-primary"
            data-testid="scene-error-pill-retry-btn"
            onClick={this.handleRetry}
          >
            Retry
          </button>
          <button
            type="button"
            className="scene-error-pill-hide-btn"
            data-testid="scene-error-pill-hide-btn"
            aria-label="Hide 3D paused notice"
            title="Hide notice"
            onClick={() => this.setState({ pillHidden: true })}
          >
            ✕
          </button>
        </div>
      );
    }

    const copy = classifySceneError(this.state.message);

    return (
      <div
        className={`scene-error-fallback${
          this.props.scopedToArViewport ? ' is-ar-viewport-recovery' : ''
        }`}
        data-testid="scene-error-overlay"
        role="dialog"
        aria-modal="false"
        aria-labelledby="scene-error-title"
        onPointerDown={this.handleBackdropPointerDown}
        onClick={this.handleBackdropClick}
      >
        <div className="scene-error-card card" data-testid="scene-error-card">
          <div className="scene-error-header">
            <div className="scene-error-title-group">
              <XeroIcon emoji="⚠️" size={18} />
              <h3 id="scene-error-title" className="scene-error-title">
                {copy.title}
              </h3>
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
                      data-testid="scene-error-tech-details"
                    >
                      {copy.technicalMessage}
                    </code>
                  </div>
                </div>
              </InfoTip>
            </div>
            <button
              type="button"
              className="scene-error-close-btn"
              data-testid="scene-error-close-btn"
              aria-label="Close notice"
              title="Close and keep browsing"
              onClick={this.handleDismiss}
            >
              ✕
            </button>
          </div>

          <p className="scene-error-summary">{copy.summary}</p>
          <p className="scene-error-hint">{copy.hint}</p>

          <div className="scene-error-actions">
            <button
              type="button"
              className="btn btn-primary scene-error-primary-btn"
              data-testid="scene-error-retry-btn"
              onClick={this.handleRetry}
            >
              <XeroIcon emoji="🔄" size={15} /> Try Again
            </button>
            <div className="scene-error-secondary-row">
              {typeof this.props.onOpenMap === 'function' && (
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="scene-error-open-map-btn"
                  onClick={this.handleOpenMap}
                >
                  <XeroIcon emoji="🗺️" size={14} /> Open Map
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                data-testid="scene-error-refresh-btn"
                onClick={this.handleRefreshPage}
              >
                ↻ Refresh Page
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                data-testid="scene-error-dismiss-btn"
                onClick={this.handleDismiss}
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
}

export default SceneErrorBoundary;
