-- Legacy devices have no verified session family. Require registration again.
ALTER TABLE customer_fcm_devices ADD COLUMN session_family_id uuid;
ALTER TABLE rider_push_devices ADD COLUMN session_family_id uuid;
UPDATE customer_fcm_devices SET invalidated_at = now() WHERE invalidated_at IS NULL;
UPDATE rider_push_devices SET invalidated_at = now() WHERE invalidated_at IS NULL;
