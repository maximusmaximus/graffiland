-- Remember historical land slugs across renames so older shared name/slug links never 404.
ALTER TABLE parcel_curations ADD COLUMN previous_slugs_json TEXT NOT NULL DEFAULT '[]';
