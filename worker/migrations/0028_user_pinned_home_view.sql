-- 0028: Persist each user's private pinned Home map camera view (lat/lng/zoom/pitch/bearing/viewMode)
-- so desktop and mobile share the same Home view across devices. Never exposed on public profiles.
ALTER TABLE users ADD COLUMN pinned_home_view_json TEXT NOT NULL DEFAULT '';
