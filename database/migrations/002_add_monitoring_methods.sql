-- Run against the selected NetPulse database. Preserve existing catalog entries on retry.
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
