-- Per-user key menu visibility preferences for Activities and Governance (both hidden by default)
ALTER TABLE users ADD COLUMN show_activities_menu INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN show_governance_menu INTEGER NOT NULL DEFAULT 0;
