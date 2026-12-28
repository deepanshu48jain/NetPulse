-- Run with the NetPulse database selected.
SET @device_catalog = '[
    {"category":"Routers and WAN gateways","types":["Router","Edge router","Core router","Branch router","SD-WAN appliance"]},
    {"category":"Switches","types":["Switch","Core switch","Distribution switch","Access switch","Data center switch"]},
    {"category":"Wireless infrastructure","types":["Wireless access point","Wireless LAN controller","Wireless bridge"]},
    {"category":"Network security appliances","types":["Firewall","VPN concentrator","Intrusion detection system","Intrusion prevention system"]},
    {"category":"Internet and carrier access equipment","types":["Modem","Optical network terminal","Cellular gateway"]},
    {"category":"Load balancers and traffic management","types":["Load balancer","Application delivery controller","Reverse proxy","WAN optimizer"]},
    {"category":"Network service appliances","types":["DNS server","DHCP server","IP address management appliance","Network time server"]},
    {"category":"Servers and compute hosts","types":["Physical server","Virtualization host","Blade server"]},
    {"category":"Storage and backup devices","types":["Network-attached storage","Storage area network array","Fibre Channel switch","Backup appliance"]},
    {"category":"End-user devices","types":["Desktop","Laptop","Thin client","Smartphone","Tablet"]},
    {"category":"Printers and imaging devices","types":["Network printer","Multifunction printer","Network scanner"]},
    {"category":"Voice and conferencing devices","types":["IP phone","IP PBX","Session border controller","Video conferencing endpoint"]},
    {"category":"Surveillance and access control","types":["IP camera","Network video recorder","Badge reader","Door controller"]},
    {"category":"IoT and building automation","types":["Smart meter","HVAC controller","Lighting gateway","IoT sensor"]},
    {"category":"Industrial and operational technology","types":["Programmable logic controller","Remote terminal unit","Industrial gateway"]},
    {"category":"Power and environmental monitoring","types":["Uninterruptible power supply (UPS)","Rack power distribution unit (PDU)","Temperature sensor","Humidity sensor"]},
    {"category":"Optical and transport equipment","types":["Managed optical transceiver","Optical multiplexer","Microwave radio"]},
    {"category":"Network monitoring and visibility","types":["Network monitoring probe","Network packet broker","Packet capture appliance"]},
    {"category":"Other or unknown devices","types":["Unclassified"]}
]';

START TRANSACTION;

-- Preserve the category ID and all of its device types on existing installations.
UPDATE device_categories SET name = 'Other or unknown devices' WHERE name = 'Discovered';

INSERT INTO device_categories (name)
SELECT catalog.category
FROM JSON_TABLE(@device_catalog, '$[*]' COLUMNS (
    category VARCHAR(100) PATH '$.category'
)) AS catalog
ON DUPLICATE KEY UPDATE id = device_categories.id;

INSERT INTO device_types (category_id, name)
SELECT c.id, catalog.type_name
FROM JSON_TABLE(@device_catalog, '$[*]' COLUMNS (
    category VARCHAR(100) PATH '$.category',
    NESTED PATH '$.types[*]' COLUMNS (type_name VARCHAR(100) PATH '$')
)) AS catalog
JOIN device_categories AS c ON c.name = catalog.category
ON DUPLICATE KEY UPDATE id = device_types.id;

COMMIT;
