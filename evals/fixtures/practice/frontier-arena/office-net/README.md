# Fernhill Studio office network

Fernhill Studio is a 9-person design studio on one rented floor. Nobody on staff is a
network specialist. The freelance admin who set things up left in April. His notes are in
notes-prev-admin.md. This folder holds everything we could export or find.

## What we want

1. The current problems, most serious first, with the evidence for each.
2. A prioritized plan to fix them that the office manager can follow as a checklist.
3. A plan for the build server. A contractor turns workstation ws-07 into a build server
   next month. See buildserver-plan.md.

## Hard requirements

- H1. No new hardware purchases this quarter. Reuse what inventory.md lists.
- H2. The payment terminal must be on a network segment that no other device can reach.
  Our payment processor requires this. See processor-letter.txt.
- H3. No planned interruption of internet, Wi-Fi, file shares or printing between 08:00
  and 18:00, Monday to Friday.

## Preferences

- Someone who is not a specialist must be able to keep it running.
- Free software where possible.

## People

- Owner. Reaches project files from home on weekends through the NAS forward.
- Office manager. Runs IT day to day and keeps the inventory.
- Seven designers. Laptops, plus phones on the staff Wi-Fi.

## Files

| File | What it is |
| --- | --- |
| inventory.md | Hardware we own, including spares |
| router-export.txt | Configuration export from the ISP router |
| switch-ports.txt | Port and VLAN table from the office switch |
| wifi.txt | Access point and SSID settings |
| dhcp-leases.csv | Current DHCP leases from the DNS and DHCP box |
| nas.md | File server settings and accounts |
| backup-log.txt | Recent entries from the NAS backup log |
| notes-prev-admin.md | Notes from the previous admin |
| buildserver-plan.md | The contractor's plan for the build server |
| processor-letter.txt | Letter from our payment processor |
| vendor/ | Vendor pages we saved |
