import React, { useState } from 'react';
import { buildShareToXUrl } from '../../utils/clipboard.js';
import { formatShortLength } from '../../utils/measurementUnits.js';
import BarcodeIcon from '../BarcodeIcon.jsx';
import InfoTip from '../InfoTip.jsx';
import InstagramIcon from '../InstagramIcon.jsx';
import XeroIcon from '../XeroIcon.jsx';

/**
 * First panel on screen ("Overview", formerly "Location & Land").
 * Shows quick actions, the oriented land mini-map, concise location summary,
 * and a "More" toggle that smoothly unfolds the rest of the stats under the map.
 */
export default function SculptureOverviewPanel({
  sculpture,
  scLandDisplayName = 'Land',
  isOwnLand = false,
  hasCoords = false,
  landMapHostRef,
  miniMapBoundary,
  geo = {},
  elevation = {},
  solar = {},
  unitSystem = 'imperial',
  googleMapsUrl = '',
  distanceLabel = '',
  showResetOriginButton = false,
  onResetOverviewMap = null,
  onOpenQrShare = null,
  onOpenInstaStory = null,
  onOpenPublishedArt = null
}) {
  const [moreOpen, setMoreOpen] = useState(false);

  return (
    <section
      className="card sculpture-panel sculpture-overview-panel"
      data-testid="sculpture-overview-panel"
      aria-label="Overview"
    >
      <div className="sculpture-panel-header">
        <div className="sculpture-panel-heading">
          <XeroIcon emoji="🗺️" size={17} />
          <span>Overview</span>
          <span className="badge teal" style={{ fontSize: 10 }}>
            {scLandDisplayName}
          </span>
        </div>
        <div className="sculpture-quick-actions-row">
          {googleMapsUrl && (
            <a
              className="btn btn-xs btn-primary"
              href={googleMapsUrl}
              target="_blank"
              rel="noreferrer"
            >
              <XeroIcon emoji="🧭" size={12} />
              <span>Navigate{distanceLabel ? ` · ${distanceLabel}` : ''}</span>
            </a>
          )}
          <a
            className="btn btn-xs"
            href={buildShareToXUrl({
              title: sculpture.title,
              landName: scLandDisplayName,
              parcelName: sculpture.parcelName || '',
              parcelId: sculpture.parcelId,
              sculptureId: sculpture.id,
              isOwnLand
            })}
            target="_blank"
            rel="noreferrer"
            title="Share this Land sculpture to X"
          >
            𝕏 Share
          </a>
          {typeof onOpenQrShare === 'function' && (
            <button
              type="button"
              className="btn btn-xs"
              data-testid="overview-share-qr-btn"
              aria-label="Show QR code to share"
              title="Show QR code to share"
              onClick={onOpenQrShare}
            >
              <BarcodeIcon size={13} />
            </button>
          )}
          {typeof onOpenInstaStory === 'function' && (
            <button
              type="button"
              className="btn btn-xs is-instagram"
              data-testid="overview-share-insta-btn"
              aria-label="Share to Instagram Story"
              title="Share to Instagram Story"
              onClick={onOpenInstaStory}
            >
              <InstagramIcon size={13} />
            </button>
          )}
          {typeof onOpenPublishedArt === 'function' && (
            <button
              type="button"
              className="btn btn-xs"
              data-testid="overview-published-art-btn"
              aria-label="Open Published Art showcase"
              title="Open Published Art showcase"
              onClick={onOpenPublishedArt}
            >
              <XeroIcon emoji="🎊" size={12} />
              <span>Published Art</span>
            </button>
          )}
        </div>
      </div>

      {hasCoords && (
        <div
          className="mini-land-map-wrap"
          data-testid="mini-land-map-wrap"
          data-boundary-source={miniMapBoundary?.hasVolumeBoundary ? 'volume' : 'bounds'}
        >
          <div className="mini-land-map-stage">
            <div ref={landMapHostRef} className="mini-land-map" />
            <span
              className="viewport-corner-view-label"
              data-testid="overview-map-view-label"
              aria-label="Land view"
            >
              <XeroIcon emoji="🗺️" size={12} />
              <span>Land</span>
            </span>
            <div
              className={`mini-land-map-info-corner ${
                showResetOriginButton && typeof onResetOverviewMap === 'function'
                  ? 'has-reset-btn'
                  : ''
              }`.trim()}
              data-testid="overview-map-info-corner"
              onPointerDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <InfoTip
                title="Land & GPS"
                mode="popover"
                align="right"
              >
                <div className="mini-land-map-info-body" data-testid="overview-map-info-body">
                  <div className="mini-land-map-info-name">
                    <XeroIcon emoji="🗺️" size={12} /> <strong>{scLandDisplayName}</strong>
                  </div>
                  {sculpture?.lat != null && sculpture?.lng != null && (
                    <div className="mono mini-land-map-info-gps" data-testid="mini-land-map-gps">
                      GPS {Number(sculpture.lat).toFixed(5)}, {Number(sculpture.lng).toFixed(5)}
                    </div>
                  )}
                  {miniMapBoundary?.sw && (
                    <div className="mono mini-land-map-info-gps" data-testid="mini-land-map-sw">
                      SW {miniMapBoundary.sw[0].toFixed(5)},{miniMapBoundary.sw[1].toFixed(5)}
                    </div>
                  )}
                </div>
              </InfoTip>
            </div>
            {showResetOriginButton && typeof onResetOverviewMap === 'function' && (
              <button
                type="button"
                className="btn viewport-reset-origin-btn"
                data-testid="mobile-overview-map-reset-origin-btn"
                aria-label="Reset overview map origin view"
                title="Reset to origin view"
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onResetOverviewMap();
                }}
              >
                <XeroIcon emoji="🎯" size={16} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Concise summary directly under the map + "More" unfold button */}
      <div className="sculpture-overview-summary-bar">
        <div className="sculpture-overview-summary-text">
          <span className="sculpture-overview-place">
            {geo.displayName || sculpture.placeName || scLandDisplayName}
          </span>
          {distanceLabel && (
            <span className="mono sculpture-overview-dist">{distanceLabel}</span>
          )}
        </div>
        <button
          type="button"
          className="btn btn-xs sculpture-overview-more-btn"
          data-testid="overview-more-toggle"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((v) => !v)}
        >
          {moreOpen ? 'Less ▴' : 'More ▾'}
        </button>
      </div>

      {moreOpen && (
        <div className="sculpture-overview-more-stats" data-testid="overview-more-stats">
          <table className="kv-table">
            <tbody>
              <tr>
                <th>Place</th>
                <td>{geo.displayName || sculpture.placeName || 'N/A'}</td>
              </tr>
              <tr>
                <th>Coordinates</th>
                <td className="mono">
                  {sculpture.lat}, {sculpture.lng}
                </td>
              </tr>
              <tr>
                <th>Land</th>
                <td>{scLandDisplayName}</td>
              </tr>
              <tr>
                <th>GPS Accuracy / Alt</th>
                <td className="mono">
                  ±
                  {sculpture.accuracy != null
                    ? formatShortLength(sculpture.accuracy, unitSystem, { decimals: 0, compact: true })
                    : '—'}{' '}
                  ·{' '}
                  {elevation.anchorAltitudeMeters != null
                    ? `${formatShortLength(elevation.anchorAltitudeMeters, unitSystem, { decimals: 1, compact: true })} alt`
                    : sculpture.altitude != null
                      ? `${formatShortLength(sculpture.altitude, unitSystem, { decimals: 0, compact: true })} alt`
                      : 'n/a'}
                  {elevation.altitudeAccuracyMeters != null
                    ? ` (±${formatShortLength(elevation.altitudeAccuracyMeters, unitSystem, { decimals: 0, compact: true })})`
                    : ''}
                </td>
              </tr>
              {(elevation.terrainElevationMeters != null ||
                elevation.heightAboveGroundMeters != null ||
                elevation.sculptureVerticalMaxM > elevation.sculptureVerticalMinM) && (
                <tr>
                  <th>Elevation / Span</th>
                  <td className="mono">
                    {elevation.terrainElevationMeters != null
                      ? `${formatShortLength(elevation.terrainElevationMeters, unitSystem, { decimals: 0, compact: true })} ground`
                      : elevation.altitudeSource || 'sensor'}
                    {elevation.heightAboveGroundMeters != null
                      ? ` · ${elevation.heightAboveGroundMeters >= 0 ? '+' : ''}${formatShortLength(elevation.heightAboveGroundMeters, unitSystem, { decimals: 1, compact: true })} AGL`
                      : ''}
                    {Number.isFinite(elevation.sculptureVerticalMinM) &&
                    Number.isFinite(elevation.sculptureVerticalMaxM)
                      ? ` · ${formatShortLength(elevation.sculptureVerticalMinM, unitSystem, { decimals: 1, compact: true })}..${formatShortLength(elevation.sculptureVerticalMaxM, unitSystem, { decimals: 1, compact: true })} Y`
                      : ''}
                  </td>
                </tr>
              )}
              <tr>
                <th>Compass / Timezone</th>
                <td className="mono">
                  {sculpture.heading != null ? `${Math.round(sculpture.heading)}°` : 'n/a'} ·{' '}
                  {sculpture.timezone || 'UTC'}
                </td>
              </tr>
              <tr>
                <th>Solar Regime</th>
                <td className="mono">
                  {solar.regime || '—'} ({solar.solarAltitudeDeg ?? '—'}° el
                  {solar.solarAzimuthDeg != null ? ` / ${solar.solarAzimuthDeg}° az` : ''})
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
