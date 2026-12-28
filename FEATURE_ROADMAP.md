# NetPulse feature roadmap

Reviewed 1 December 2026 against the NetPulse source and the two local NMS projects. The five dashboard view files match across the references. Their sidebar implementations differ, and NMSv3.0 adds useful detail to inventory import, topology discovery, and downtime reporting.

**Start with the homepage.** NetPulse already has the collapsible sidebar and GIS device map. The next dashboard changes can use existing records: let operators see alerts alongside the map, and show which device categories are affected. Network-wide topology and automatic dashboard refresh shipped on 6 December 2026.

The 14 recommendations below follow the original lists in order: six dashboard features and eight project-wide features.

## Dashboard and navigation

| Feature | NetPulse status | What the operator gains |
| --- | --- | --- |
| Collapsible desktop sidebar | Implemented | More horizontal space for maps and tables |
| Dashboard tabs and GIS device map | Four tabs, GIS visible on sign-in | A geographic view of device health |
| Interactive network topology | Implemented with LLDP, MAC evidence and manual links | A way to trace connections between devices |
| Alerts alongside the map | Proposed | Incident context while investigating a location |
| Automatic refresh | Implemented across dashboard tabs | Updates the active view every 30 seconds |
| Health trends and operations metrics | Partly implemented | A view of which device groups and incidents need attention |

### 1. Collapsible desktop sidebar

The Mridul sidebar opens when the pointer reaches the left edge. NMSv3.0 uses a visible menu button. NetPulse adopted the visible control and collapses its desktop sidebar into a Lucide icon rail, giving the released width to the current view. The sidebar remembers the choice across navigation and reloads. Keep the active page identifiable and the navigation labels and logout action accessible by keyboard in either state. [Mridul sidebar](../NMS-Mridul_Sir/NMS-AD-V1/web_application/client/src/components/layout/SideMenu.tsx) · [NMSv3.0 sidebar](../NMSv3.0/NMS-AD-V1/web_application/client/src/components/layout/SideMenu.tsx) · [NetPulse sidebar behavior](public/app.js)

### 2. Dashboard tabs and GIS device map

Both references open on GIS and also offer Analytics, Network, and Operations tabs. NetPulse opens on **GIS Map** after sign-in. **Analytics** shows network metrics and device health. **Network Topology** shows the network-wide link map and selected device details. **Operations** lists priority alerts and mean response time. Each tab has a direct link. [NMS dashboard](../NMSv3.0/NMS-AD-V1/web_application/client/src/pages/dashboard/Dashboard.tsx) · [NetPulse dashboard](views/dashboard.ejs)

The GIS map is implemented. Operators can filter by inventory location, identify device category and status from a marker, and select individual devices that share coordinates. The detail panel gives the name, IP address, type, status, location, and coordinates. The mapped and missing counts explain why some inventory has no marker. The map opens centered on India, including its islands, for every location selection. The opening scale is the zoom-out limit. Neighbouring countries and their devices remain visible. [NMS GIS view](../NMSv3.0/NMS-AD-V1/web_application/client/src/pages/dashboard/GISView.tsx) · [NetPulse GIS view](views/partials/device-map.ejs) · [Map behavior](public/device-map.js)

### 3. Interactive network topology

The network-wide graph includes monitored devices with no connections and LLDP neighbors without management addresses. Operators can pan, zoom, filter by category, and inspect a device's status, known ports and link evidence. [Topology map](views/partials/network-graph.ejs) · [Device detail](views/partials/topology.ejs)

### 4. Alerts alongside the map

Borrow the NMS GIS alert drawer and give it a visible **Alerts** button with an active count. Reuse the priority-alert data already shown on the Dashboard. Each entry should show severity, device, message, and time. Opening the drawer, inspecting an alert, and closing it should return the operator to the same location, zoom level, and selected device. For a site outage, the operator can then see what happened and where it happened in one view. [NMS map alert drawer](../NMSv3.0/NMS-AD-V1/web_application/client/src/pages/dashboard/GISView.tsx) · [NetPulse priority-alert query](src/monitoring.js)

### 5. Automatic refresh

Each dashboard tab refreshes silently every 30 seconds while active. GIS and topology preserve map position and selection. Failed requests retain the previous snapshot. [Dashboard refresh](public/dashboard-refresh.js)

### 6. Health trends and operations metrics

Keep the four existing Dashboard metrics. Add two charts first: **device health by category** and **alert volume by severity over time**. The first answers “Are cameras, switches, or servers affected?” The second shows whether the fault count is growing. Use the existing device statuses, including degraded and unknown, and show the period covered by each chart. [NetPulse overview queries](src/monitoring.js) · [NMS Analytics view](../NMSv3.0/NMS-AD-V1/web_application/client/src/pages/dashboard/AnalyticView.tsx)

As incident history grows, show open, acknowledged, and resolved counts, then trend the mean time to acknowledge and resolve incidents. NetPulse already shows mean acknowledgment time as a single value. A trend lets a shift lead see whether response times are improving. Add busiest ports and bandwidth trends when interface traffic history is available. [NMS Operations metrics](../NMSv3.0/NMS-AD-V1/web_application/client/src/pages/dashboard/OperationsView.tsx) · [NMS dashboard queries](../NMSv3.0/NMS-AD-V1/web_application/server/src/modules/dashboard/dashboard.handler.ts)

## Project-wide monitoring and operations

### 7. Device onboarding and bulk import

The Devices page currently lists inventory. Give administrators controls to add, edit, pause monitoring, and retire devices. Retirement should preserve the device’s outage history. Include location and optional coordinates in onboarding so a newly registered device can appear on the GIS map immediately. [NetPulse inventory view](views/monitoring.ejs) · [Current inventory and availability schema](database/schema.sql)

For a site rollout, provide a downloadable spreadsheet template, accept category names, and report validation errors by row and field. A technician should be able to correct “unknown category” or a duplicate IP address without looking up internal IDs. NMSv3.0 is the better import reference because it accepts category names as well as IDs. Its SNMP identity collection is also useful for filling vendor, model, and MAC address where devices expose them. [NMSv3.0 device import](../NMSv3.0/NMS-AD-V1/web_application/server/src/modules/devices/devices.handler.ts) · [SNMP device identity](../NMSv3.0/NMS-AD-V1/polling_application/poller/snmp_utils.py)

### 8. Scheduled polling and collection health

NetPulse has a monitoring-method catalog, metric tables, and availability tracking. An external source currently supplies observations. Start a built-in collector with ICMP reachability, round-trip latency, and packet loss. Use SNMP for interface state and traffic counters. Allow polling intervals by category so core switches and field devices can run on different schedules. [NetPulse operating guide](Install.txt) · [Mridul polling engine](../NMS-Mridul_Sir/NMS-AD-V1/polling_application/poller/poller.py)

Show the last successful observation and collection status. Distinguish a confirmed device outage from a loss of collector visibility. When the collector stops reporting, end the observed period and mark coverage unknown. Otherwise an entire site can appear healthy for hours after collection fails, or accumulate downtime that was never observed. [NetPulse downtime calculation](src/downtime.js) · [NMS heartbeat service](../NMSv3.0/NMS-AD-V1/web_application/server/src/services/deviceStatusService.ts)

### 9. Automatic alerts, repeat suppression, and recovery

Open an alert on a confirmed outage or when a measured value crosses a configured threshold. Allow thresholds by device category and metric. If the same interface exceeds its threshold for ten consecutive polls, keep one open incident, increment its repeat count, and record its latest occurrence. Record recovery against that incident when the condition clears. This gives the operator one history from detection through recovery. [NMS threshold evaluation](../NMSv3.0/NMS-AD-V1/polling_application/poller/poller.py) · [Repeat suppression](../NMSv3.0/NMS-AD-V1/api/utils/createEvent.js) · [Recovery handling](../NMSv3.0/NMS-AD-V1/api/utils/autoClose.js)

### 10. Incident ownership, notifications, and escalation

Turn the Alerts list into a work queue with **Acknowledge**, **Assign**, **Comment**, and **Resolve** actions. Show the current owner, when each action happened, who performed it, and the resolution note. A second operator taking over a shift should be able to see who is investigating an outage and what has already been tried. [NetPulse Alerts view](views/monitoring.ejs) · [NMS event actions and comments](../NMSv3.0/NMS-AD-V1/api/routes/events.js)

Notify the responsible team when a critical incident opens or is assigned. Escalate unresolved incidents after a configurable interval and retain delivery outcomes. The topology webhook already sends the suspected upstream incident and affected endpoint events together. That keeps one failed switch from generating a separate escalation email for every camera it serves. [NMS escalation rules](../NMSv3.0/NMS-AD-V1/api/utils/escalation.js) · [Notification delivery history](../NMSv3.0/NMS-AD-V1/api/utils/mailer.js)

### 11. Device-to-device topology and related alarms

Discovery refreshes LLDP and MAC forwarding-table observations per switch. Operators can record manual links that survive discovery. Related alarms identify a suspected upstream outage and list individual affected events. An optional HTTPS webhook delivers grouped notifications and records delivery outcomes. Broader assignment, team routing and escalation remain in item 10. [Discovery](src/discovery.js) · [Alarm correlation](src/related-alarms.js) · [Operating guide](Install.txt)

### 12. Per-device and per-port performance history

The Performance page lists individual samples in time order. Add device, interface, and time-range selection, then plot inbound and outbound throughput. Show peak usage, the busiest ports, and utilization where port speed is known. From a switch outage, an operator should be able to select the incident period and see whether an uplink was congested beforehand. Build this on timestamped counter samples from the polling service. [NetPulse performance query](src/monitoring.js) · [NMS port traffic collection](../NMSv3.0/NMS-AD-V1/polling_application/poller/collectors.py) · [NMS bandwidth report](../NMSv3.0/NMS-AD-V1/web_application/client/src/pages/reports/BandwidthReport.tsx)

### 13. Downtime and SLA reporting

Extend the existing date-range report with device and category filters, daily and monthly summaries, configurable availability targets, and a print-ready view. Keep the individual outage and recovery records available from the summary so an operator can explain which incidents drove a missed target. NMSv3.0 is the stronger reference for switching between individual incidents, daily totals, and longer-period device summaries. [NetPulse downtime report](views/downtime.ejs) · [NMSv3.0 downtime views](../NMSv3.0/NMS-AD-V1/web_application/client/src/pages/reports/DowntimeReport.tsx)

Report **observation coverage** alongside availability and the service-level agreement (SLA) target. A device that answered every poll during one observed day might show 100% availability for that day. A monthly report must also show the remaining unobserved time so an operator can decide whether there is enough evidence to assess the commitment. Preserve NetPulse’s existing treatment of unknown and unmonitored periods. [NetPulse observed-time calculation](src/downtime.js) · [NMS SLA targets and summaries](../NMSv3.0/NMS-AD-V1/api/routes/device.js)

### 14. Live operations view

Start with device states, health totals, and critical alerts. Once incident assignment exists, update ownership and acknowledgment on the open dashboard too. Keep the most recent device observation visible separately from page refresh time. A page can refresh successfully while a collector is offline. [NMS event stream](../NMSv3.0/NMS-AD-V1/web_application/server/src/modules/events/events.stream.ts) · [NMS Operations view](../NMSv3.0/NMS-AD-V1/web_application/client/src/pages/dashboard/OperationsView.tsx)

## Suggested delivery order

1. **Finish the homepage improvements supported by current data.** Add a map alert drawer, device health by category, and an alert-volume chart.
2. **Deliver one complete incident workflow.** Import a switch, poll it, detect an outage, let an operator acknowledge it, and record recovery on the same incident and in the downtime report. Stop the collector separately and verify that this creates a coverage gap.
3. **Connect the remaining views to measured history.** Use counter samples for port trends and observation and incident history for SLA and operations reporting.
