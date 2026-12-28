-- NetPulse MVP database schema
-- Target: MySQL 8.0.29+

CREATE DATABASE IF NOT EXISTS nms_db
    CHARACTER SET utf8mb4
    COLLATE utf8mb4_unicode_ci;

USE nms_db;

CREATE TABLE IF NOT EXISTS monitoring_methods (
    code            VARCHAR(64) NOT NULL,
    name            VARCHAR(100) NOT NULL,
    category        VARCHAR(40) NOT NULL,
    description     VARCHAR(255) NOT NULL,

    PRIMARY KEY (code)
) ENGINE=InnoDB;

INSERT INTO monitoring_methods (code, name, category, description) VALUES
    ('icmp', 'ICMP', 'Reachability', 'Measure reachability, round-trip time and packet loss with echo requests.'),
    ('tcp_service', 'TCP service check', 'Service check', 'Check whether a service accepts a TCP connection on its configured port.'),
    ('udp_service', 'UDP service check', 'Service check', 'Send a service-specific UDP request and check for the expected response.'),
    ('snmp_v1', 'SNMP v1', 'Polling', 'Read device status and counters using SNMP v1.'),
    ('snmp_v2c', 'SNMP v2c', 'Polling', 'Read device status and counters using SNMP v2c.'),
    ('snmp_v3', 'SNMP v3', 'Polling', 'Read device status and counters using the configured SNMP v3 security level.'),
    ('snmp_trap', 'SNMP Traps', 'Event reception', 'Receive asynchronous notifications from SNMP agents.'),
    ('http', 'HTTP', 'Service check', 'Request a web endpoint over HTTP and check its response.'),
    ('https', 'HTTPS', 'Service check', 'Request a web endpoint over TLS and check its response.'),
    ('ssh', 'SSH', 'Polling', 'Collect device status or metrics through an authenticated SSH session.'),
    ('wmi', 'WMI', 'Polling', 'Query Windows Management Instrumentation for host inventory and performance data.'),
    ('onvif', 'ONVIF', 'Discovery', 'Discover network video devices and retrieve their capabilities and media profiles.'),
    ('rtsp', 'RTSP', 'Service check', 'Check whether a media server responds to RTSP requests for a stream.'),
    ('syslog', 'Syslog', 'Event reception', 'Receive log messages sent by devices and services.'),
    ('arp', 'ARP discovery', 'Discovery', 'Read ARP mappings to associate IPv4 addresses with MAC addresses.'),
    ('lldp', 'LLDP discovery', 'Discovery', 'Identify adjacent devices and ports from LLDP neighbor information.'),
    ('mac_table', 'MAC table discovery', 'Discovery', 'Read switch forwarding tables to associate learned MAC addresses with switch ports.'),
    ('rest_api', 'Generic REST API collector', 'Polling', 'Query REST endpoints for inventory, status or metrics.')
ON DUPLICATE KEY UPDATE code = monitoring_methods.code;

CREATE TABLE users (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    username        VARCHAR(100) NOT NULL,
    email           VARCHAR(255) NOT NULL,
    password_hash   VARCHAR(255) NOT NULL,
    role            ENUM('administrator', 'operator', 'viewer') NOT NULL DEFAULT 'viewer',
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE KEY uq_users_username (username),
    UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB;

CREATE TABLE device_categories (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    name            VARCHAR(100) NOT NULL,
    description     VARCHAR(255) NULL,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE KEY uq_device_categories_name (name)
) ENGINE=InnoDB;

CREATE TABLE device_types (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    category_id     BIGINT UNSIGNED NOT NULL,
    name            VARCHAR(100) NOT NULL,
    description     VARCHAR(255) NULL,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE KEY uq_device_types_category_name (category_id, name),
    KEY idx_device_types_category (category_id),
    CONSTRAINT fk_device_types_category
        FOREIGN KEY (category_id) REFERENCES device_categories (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE devices (
    id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    device_type_id      BIGINT UNSIGNED NOT NULL,
    name                VARCHAR(150) NOT NULL,
    hostname            VARCHAR(255) NULL,
    ip_address          VARCHAR(45) NOT NULL,
    device_username     VARCHAR(255) NULL,
    device_password_encrypted BLOB NULL,
    vendor              VARCHAR(100) NULL,
    model               VARCHAR(100) NULL,
    location            VARCHAR(255) NULL,
    latitude            DECIMAL(9,6) NULL,
    longitude           DECIMAL(9,6) NULL,
    monitoring_protocol ENUM('icmp', 'snmp', 'both') NOT NULL DEFAULT 'icmp',
    snmp_port           SMALLINT UNSIGNED NULL DEFAULT 161,
    snmp_version        ENUM('v1', 'v2c', 'v3') NULL,
    status              ENUM('unknown', 'up', 'down', 'warning') NOT NULL DEFAULT 'unknown',
    is_monitored        BOOLEAN NOT NULL DEFAULT TRUE,
    last_seen_at        DATETIME NULL,
    last_checked_at     DATETIME(3) NULL,
    status_changed_at   DATETIME(3) NULL,
    created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE KEY uq_devices_ip_address (ip_address),
    CONSTRAINT chk_devices_latitude CHECK (latitude BETWEEN -90 AND 90),
    CONSTRAINT chk_devices_longitude CHECK (longitude BETWEEN -180 AND 180),
    KEY idx_devices_status (status),
    KEY idx_devices_type (device_type_id),
    CONSTRAINT fk_devices_type
        FOREIGN KEY (device_type_id) REFERENCES device_types (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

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

CREATE TABLE interfaces (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    device_id       BIGINT UNSIGNED NOT NULL,
    interface_index INT UNSIGNED NOT NULL,
    name            VARCHAR(100) NOT NULL,
    description     VARCHAR(255) NULL,
    mac_address     VARCHAR(17) NULL,
    ip_address      VARCHAR(45) NULL,
    speed_bps       BIGINT UNSIGNED NULL,
    admin_status    ENUM('up', 'down', 'testing', 'unknown') NOT NULL DEFAULT 'unknown',
    oper_status     ENUM('up', 'down', 'testing', 'unknown') NOT NULL DEFAULT 'unknown',
    is_monitored    BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE KEY uq_interfaces_device_index (device_id, interface_index),
    KEY idx_interfaces_device (device_id),
    KEY idx_interfaces_oper_status (oper_status),
    CONSTRAINT fk_interfaces_device
        FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE metric_samples (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    device_id       BIGINT UNSIGNED NOT NULL,
    interface_id    BIGINT UNSIGNED NULL,
    metric_name     VARCHAR(80) NOT NULL,
    metric_value    DECIMAL(20,4) NOT NULL,
    unit            VARCHAR(30) NULL,
    recorded_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (id),
    KEY idx_metrics_device_time (device_id, recorded_at),
    KEY idx_metrics_interface_time (interface_id, recorded_at),
    KEY idx_metric_latest (device_id, interface_id, metric_name, recorded_at, id),
    KEY idx_metrics_name_time (metric_name, recorded_at),
    CONSTRAINT fk_metrics_device
        FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE,
    CONSTRAINT fk_metrics_interface
        FOREIGN KEY (interface_id) REFERENCES interfaces (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE alerts (
    id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    device_id           BIGINT UNSIGNED NOT NULL,
    interface_id        BIGINT UNSIGNED NULL,
    severity            ENUM('info', 'warning', 'critical') NOT NULL DEFAULT 'warning',
    status              ENUM('open', 'acknowledged', 'resolved') NOT NULL DEFAULT 'open',
    alert_type          VARCHAR(80) NOT NULL,
    message             VARCHAR(500) NOT NULL,
    triggered_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    acknowledged_at     DATETIME NULL,
    acknowledged_by     BIGINT UNSIGNED NULL,
    resolved_at         DATETIME NULL,
    created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    KEY idx_alerts_status_severity (status, severity),
    KEY idx_alerts_device_time (device_id, triggered_at),
    CONSTRAINT fk_alerts_device
        FOREIGN KEY (device_id) REFERENCES devices (id) ON DELETE CASCADE,
    CONSTRAINT fk_alerts_interface
        FOREIGN KEY (interface_id) REFERENCES interfaces (id) ON DELETE SET NULL,
    CONSTRAINT fk_alerts_acknowledged_by
        FOREIGN KEY (acknowledged_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB;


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
