-- Apply once to an existing NetPulse database.
ALTER TABLE devices
    ADD COLUMN last_checked_at DATETIME(3) NULL,
    ADD COLUMN status_changed_at DATETIME(3) NULL;

CREATE TRIGGER devices_status_clock BEFORE UPDATE ON devices
FOR EACH ROW SET NEW.status_changed_at =
    IF(OLD.is_monitored <> NEW.is_monitored OR (NEW.is_monitored AND
       (OLD.status <> NEW.status OR (NEW.status = 'unknown' AND OLD.last_checked_at IS NULL
        AND NEW.last_checked_at IS NOT NULL AND OLD.status_changed_at IS NULL))),
       UTC_TIMESTAMP(3), OLD.status_changed_at);

CREATE TABLE icmp_probe_rounds (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    device_id BIGINT UNSIGNED NOT NULL,
    ip_address VARCHAR(45) NOT NULL,
    observed_at DATETIME(3) NOT NULL,
    attempts TINYINT UNSIGNED NOT NULL,
    replies TINYINT UNSIGNED NOT NULL,
    latency_ms DECIMAL(12,4) NULL,
    KEY idx_probe_device_time (device_id, observed_at),
    KEY idx_probe_expiry (observed_at),
    FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE INDEX idx_metric_latest ON metric_samples
    (device_id, interface_id, metric_name, recorded_at, id);
