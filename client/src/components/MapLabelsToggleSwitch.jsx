import React from 'react';

/**
 * Ultra-compact bottom-right map switch to toggle floating map labels ON/OFF.
 * Defaults to ON. Uses an invisible expanded touch target (`::after` in CSS)
 * so thumbs can tap it effortlessly while keeping visual footprint minimal.
 */
export default function MapLabelsToggleSwitch({
  checked = true,
  onToggle,
  className = '',
  testId = 'map-labels-toggle'
}) {
  const isOn = Boolean(checked);
  const stop = (e) => {
    e.stopPropagation();
  };
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      aria-label={isOn ? 'Labels on — tap to hide map labels' : 'Labels off — tap to show map labels'}
      title={isOn ? 'Hide map labels' : 'Show map labels'}
      className={`map-labels-switch ${isOn ? 'is-on' : 'is-off'} ${className}`.trim()}
      data-testid={testId}
      data-labels-on={isOn ? 'true' : 'false'}
      onPointerDown={stop}
      onTouchStart={stop}
      onMouseDown={stop}
      onClick={(e) => {
        e.stopPropagation();
        onToggle?.(!isOn);
      }}
    >
      <span className="map-labels-switch-text">Labels</span>
      <span className="map-labels-switch-track" aria-hidden="true">
        <span className="map-labels-switch-thumb" />
      </span>
    </button>
  );
}
