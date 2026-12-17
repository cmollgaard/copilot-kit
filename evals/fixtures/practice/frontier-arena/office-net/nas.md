# NAS: Qorvane DS-420

Written by the office manager from the StorOS settings pages, 2026-11-28.

## System

- StorOS 6.2.4, installed in 2022.
- The update page says: "Your system is up to date for StorOS 6."
- Admin web UI: https://192.168.1.20:5001, with HTTP on 5000.
- The router forwards WAN port 5001 to the admin UI so the owner can reach files from home
  on weekends.
- EZ-Connect remote access: on.
- Snapshots: off.
- Firewall in StorOS: off.

## Accounts

| Account | Used by | Notes |
| --- | --- | --- |
| admin | Previous admin; the office manager now | Full admin. The contractor's build-server plan also uses it. |
| backup | All 9 laptops | One shared password saved in the backup app on every laptop |
| owner, office-mgr, design-01 to design-07 | Staff | One account per person |

## Shares

| Share | Access | Notes |
| --- | --- | --- |
| projects | All staff read/write | Live client work, 7.1 TB |
| finance | Owner and office manager | 0.3 TB |
| archive | All staff read-only | Finished projects, 1.9 TB |
| laptop-backups | backup account read/write | Nightly laptop backups, 0.3 TB |

## Backup

- Job "Nightly": all shares to USB1 (the 12 TB USB disk plugged into the NAS) at 01:00.
  Keeps up to 14 versions.
- No other copy exists. Nothing leaves the building.
- The spare 12 TB disk in the office manager's drawer is unused.
