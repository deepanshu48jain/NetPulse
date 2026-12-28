CREATE TABLE IF NOT EXISTS device_availability_periods (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    device_id       BIGINT UNSIGNED NOT NULL,
    state           ENUM('online', 'offline', 'unknown', 'unmonitored') NOT NULL,
    started_at      DATETIME(3) NOT NULL,
    ended_at        DATETIME(3) NULL,
    next_state      ENUM('online', 'offline', 'unknown', 'unmonitored') NULL,
    open_device_id  BIGINT UNSIGNED GENERATED ALWAYS AS
                        (CASE WHEN ended_at IS NULL THEN device_id END) STORED,
    PRIMARY KEY (id),
    UNIQUE KEY uq_availability_open (open_device_id),
    KEY idx_availability_device_time (device_id, started_at),
    CONSTRAINT fk_availability_device FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE RESTRICT,
    CONSTRAINT chk_availability_end CHECK (
        (ended_at IS NULL AND next_state IS NULL) OR
        (ended_at IS NOT NULL AND next_state IS NOT NULL AND ended_at >= started_at)
    )
) ENGINE=InnoDB;

DELIMITER //
CREATE TRIGGER IF NOT EXISTS devices_availability_insert AFTER INSERT ON devices
FOR EACH ROW
    INSERT INTO device_availability_periods (device_id, state, started_at)
    VALUES (NEW.id, CASE WHEN NEW.is_monitored = 0 THEN 'unmonitored'
             WHEN NEW.status = 'up' THEN 'online'
             WHEN NEW.status = 'down' THEN 'offline'
             ELSE 'unknown' END, UTC_TIMESTAMP(3))//

CREATE TRIGGER IF NOT EXISTS devices_availability_update AFTER UPDATE ON devices
FOR EACH ROW
BEGIN
    DECLARE observed_state VARCHAR(16);
    DECLARE previous_state VARCHAR(16) DEFAULT NULL;
    DECLARE observed_at DATETIME(3) DEFAULT UTC_TIMESTAMP(3);
    DECLARE previous_start DATETIME(3);
    IF NEW.status <> OLD.status OR NEW.is_monitored <> OLD.is_monitored THEN
        SET observed_state = CASE WHEN NEW.is_monitored = 0 THEN 'unmonitored'
             WHEN NEW.status = 'up' THEN 'online'
             WHEN NEW.status = 'down' THEN 'offline'
             ELSE 'unknown' END;
        SELECT state, started_at INTO previous_state, previous_start
        FROM device_availability_periods WHERE open_device_id = NEW.id FOR UPDATE;
        IF previous_state IS NULL OR previous_state <> observed_state THEN
            IF previous_state IS NOT NULL THEN
                SET observed_at = GREATEST(observed_at, previous_start);
                UPDATE device_availability_periods SET ended_at = observed_at, next_state = observed_state
                WHERE open_device_id = NEW.id;
            END IF;
            INSERT INTO device_availability_periods (device_id, state, started_at)
            VALUES (NEW.id, observed_state, observed_at);
        END IF;
    END IF;
END//
DELIMITER ;

-- Begin existing devices at enrollment time. Earlier transition times are unknown.
INSERT INTO device_availability_periods (device_id, state, started_at)
SELECT d.id, CASE WHEN d.is_monitored = 0 THEN 'unmonitored'
             WHEN d.status = 'up' THEN 'online'
             WHEN d.status = 'down' THEN 'offline'
             ELSE 'unknown' END, UTC_TIMESTAMP(3)
FROM devices d
WHERE NOT EXISTS (SELECT 1 FROM device_availability_periods p WHERE p.open_device_id = d.id)
ORDER BY d.id
ON DUPLICATE KEY UPDATE id = device_availability_periods.id;
