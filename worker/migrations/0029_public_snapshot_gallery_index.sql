-- 0029_public_snapshot_gallery_index.sql: Optimize newest-first public Camera Snapshot gallery feed reads.
CREATE INDEX IF NOT EXISTS idx_camera_snapshots_public_feed
  ON camera_snapshots (deleted, status, created_at DESC);
