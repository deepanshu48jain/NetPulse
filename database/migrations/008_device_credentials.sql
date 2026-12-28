-- Apply once to an existing NetPulse database before updating the app.
ALTER TABLE devices
    ADD COLUMN device_username VARCHAR(255) NULL AFTER ip_address,
    ADD COLUMN device_password_encrypted BLOB NULL AFTER device_username;
