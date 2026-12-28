CREATE TABLE IF NOT EXISTS mac_snapshots (
    source_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    observed_at DATETIME(3) NOT NULL,
    FOREIGN KEY (source_id) REFERENCES devices(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS mac_observations (
    source_id BIGINT UNSIGNED NOT NULL,
    fdb_id BIGINT NOT NULL,
    mac CHAR(17) CHARACTER SET ascii NOT NULL,
    bridge_port INT UNSIGNED NOT NULL,
    if_index INT UNSIGNED NULL,
    PRIMARY KEY (source_id, fdb_id, mac),
    FOREIGN KEY (source_id) REFERENCES mac_snapshots(source_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS manual_links (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    lower_device BIGINT UNSIGNED NOT NULL,
    higher_device BIGINT UNSIGNED NOT NULL,
    lower_port VARCHAR(100) NOT NULL,
    higher_port VARCHAR(100) NOT NULL,
    upstream_is_lower BOOLEAN NOT NULL,
    recorded_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_manual_endpoints (lower_device, higher_device, lower_port, higher_port),
    CHECK (lower_device < higher_device),
    FOREIGN KEY (lower_device) REFERENCES devices(id) ON DELETE CASCADE,
    FOREIGN KEY (higher_device) REFERENCES devices(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS topology_notifications (
    root_alert_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    attempts INT UNSIGNED NOT NULL DEFAULT 0,
    next_attempt_at DATETIME(3) NOT NULL,
    delivered_at DATETIME(3) NULL,
    last_status VARCHAR(80) NULL,
    FOREIGN KEY (root_alert_id) REFERENCES alerts(id) ON DELETE CASCADE
) ENGINE=InnoDB;
