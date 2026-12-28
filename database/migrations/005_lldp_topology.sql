CREATE TABLE IF NOT EXISTS lldp_snapshots (
    source_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    observed_at DATETIME(3) NOT NULL,
    FOREIGN KEY (source_id) REFERENCES devices (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lldp_neighbors (
    source_id BIGINT UNSIGNED NOT NULL,
    local_port_number INT UNSIGNED NOT NULL,
    remote_index INT UNSIGNED NOT NULL,
    local_port VARCHAR(255) NOT NULL,
    peer_id BIGINT UNSIGNED NULL,
    chassis_id VARCHAR(520) NOT NULL,
    peer_name VARCHAR(255) NOT NULL,
    peer_port VARCHAR(255) NOT NULL,
    PRIMARY KEY (source_id, local_port_number, remote_index),
    KEY idx_lldp_peer (peer_id),
    FOREIGN KEY (source_id) REFERENCES lldp_snapshots (source_id) ON DELETE CASCADE,
    FOREIGN KEY (peer_id) REFERENCES devices (id) ON DELETE SET NULL
) ENGINE=InnoDB;
