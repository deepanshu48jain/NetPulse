# NetPulse database design

This is the initial MySQL schema for NetPulse. It intentionally keeps the data model small so the first version is easy to build and change.

## Tables

| Table | Purpose |
| --- | --- |
| `users` | Login accounts, unique usernames, and simple role-based access |
| `monitoring_methods` | Catalog of monitoring methods and protocols, keyed by a stable code |
| `device_categories` | Broad groups such as Network, Security, Computing, and Power |
| `device_types` | Device types within a category, such as Router, Firewall, or Server |
| `devices` | Routers, switches, servers, firewalls, and other monitored hosts |
| `device_availability_periods` | UTC state intervals per device used by the downtime report |
| `interfaces` | Network interfaces discovered on each device |
| `lldp_snapshots` | Latest completed LLDP read and UTC timestamp per reporting device |
| `lldp_neighbors` | Reported local and remote ports, chassis identity, and optional inventory peer |
| `mac_snapshots`, `mac_observations` | Latest completed forwarding-table read, bridge port, interface index and forwarding database |
| `manual_links` | Operator-recorded device endpoints, ports and upstream direction |
| `topology_notifications` | Grouped webhook delivery attempts, last outcome and successful delivery time per upstream alert |
| `metric_samples` | Time-series readings such as latency, CPU usage, traffic, and packet loss |
| `alerts` | Active and historical monitoring alerts |

## Relationships

The standalone `monitoring_methods` catalog lists each method's display name,
category and purpose. For example, `snmp_v3` identifies polling and
`snmp_trap` identifies event reception. Per-device monitoring settings live in
`devices`.

```text
device_categories 1 ---- * device_types 1 ---- * devices
                                                     |
                         +---------------------------+------------------+
                         |                           |                  |
                         * interfaces                * metric_samples   * alerts
                               |                                           |
                               +---- * metric_samples                      +---- 0..1 users
                                                                            (acknowledged_by)
```

Each device has one type, and each type belongs to one category. For example:

| Category | Possible types |
| --- | --- |
| Network Infrastructure | Router, Switch, Access Point |
| Security | Firewall, IDS, VPN Gateway |
| Computing | Physical Server, Virtual Machine |
| Power | UPS, PDU |

Categories and types are stored as data instead of MySQL enums, so administrators can add new ones without altering the schema.

Both `metric_samples` and `alerts` can refer either to a whole device or to a particular interface. Their `interface_id` is therefore nullable.

## Availability history

Each device has one open availability period. Database triggers close it and
open the next period in the same transaction when the reachability state
changes. Repeated observations keep the current period open. The device
foreign key retains the inventory entry while report history exists. For
upgrade steps, collector status conventions and the reporting formula, see
`Install.txt`.

## Suggested metric names

The `metric_name` column is deliberately flexible for the MVP. Use consistent names in the application, for example:

- `availability` (`percent`)
- `latency` (`ms`)
- `packet_loss` (`percent`)
- `cpu_usage` (`percent`)
- `memory_usage` (`percent`)
- `traffic_in` (`bps`)
- `traffic_out` (`bps`)

## Setup

NetPulse runs in Docker and connects to the Windows MySQL service through
`host.docker.internal`. It does not create or run a Docker MySQL service. From
the project root, run:

```bash
cp .env.example .env
# Fill in every value in .env. Generate SESSION_SECRET with a cryptographic
# random generator, for example: openssl rand -hex 32
docker compose up --build
```

Then open `http://localhost:3000` and sign in with the username or email address
of any active account stored in the `users` table. NetPulse does not ship with
or display a default account.

For a manual database-only setup, run the schema with a MySQL account allowed to create databases:

```bash
mysql -u root -p < database/schema.sql
mysql -u root -p nms_db < database/migrations/007_device_catalog.sql
```

The schema creates a database named `nms_db`. NetPulse user passwords must be stored as bcrypt
hashes or as application-generated scrypt hashes in the form
`scrypt$<salt>$<hex key>`, never as plain text. Database credentials and the
session signing secret are required environment variables and must not be
committed. For optional device login credentials, existing installations must
apply `database/migrations/008_device_credentials.sql`. Set `DEVICE_CREDENTIAL_KEY`
as described in `Install.txt` to save device passwords. The encrypted password
column holds the 12-byte IV, 16-byte authentication tag and AES-256-GCM ciphertext
in that order. SNMP discovery uses its own environment configuration.

Keep `COOKIE_SECURE=false` for local HTTP. Set it to `true` when NetPulse is
served through HTTPS in production.

Set `DB_HOST=host.docker.internal` in `.env` and supply the Windows MySQL
server's `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD`. On startup,
NetPulse automatically renames an existing `users.name` column to
`users.username` and adds a unique username index. The configured database
account therefore needs `ALTER` permission during this migration.

For an existing database, add the methods catalog by running
`database/migrations/002_add_monitoring_methods.sql` with the NetPulse database
selected. Running it again adds missing starter entries and preserves local edits.
Populate the device categories and types with `database/migrations/007_device_catalog.sql`
in the same database. See `Install.txt` for Windows commands.

The browser test also takes its account from the environment:

```bash
TEST_LOGIN_EMAIL=... TEST_LOGIN_USERNAME=... TEST_LOGIN_PASSWORD=... python tests/e2e.py
```

When upgrading a database created before the `username` column was introduced,
apply the migration before starting the updated application:

```bash
mysql -u "$DB_USER" -p "$DB_NAME" < database/migrations/001_rename_user_name_to_username.sql
```

## Early operational note

`metric_samples` will grow much faster than the other tables. Once collection is implemented, add a scheduled retention job—for example, delete raw samples older than 30 or 90 days. Aggregated history and configurable alert rules can be added later without changing the basic inventory model.
