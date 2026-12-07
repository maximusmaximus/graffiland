-- 0024: Store datum-normalized MSL anchor altitude & accuracy on land_volumes
-- so cross-device AR (Android WGS84 vs iOS/DEM EGM96) can render multi-story lands
-- below or above the viewer cleanly without geoid mismatch offsets.
ALTER TABLE land_volumes ADD COLUMN anchor_altitude_msl_m REAL;
ALTER TABLE land_volumes ADD COLUMN altitude_accuracy_m REAL;
ALTER TABLE land_volumes ADD COLUMN altitude_source TEXT NOT NULL DEFAULT '';
