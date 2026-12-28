-- Apply once to the selected NetPulse database when upgrading a pre-GIS installation.
ALTER TABLE devices
    ADD COLUMN latitude DECIMAL(9,6) NULL AFTER location,
    ADD COLUMN longitude DECIMAL(9,6) NULL AFTER latitude,
    ADD CONSTRAINT chk_devices_latitude CHECK (latitude BETWEEN -90 AND 90),
    ADD CONSTRAINT chk_devices_longitude CHECK (longitude BETWEEN -180 AND 180);
