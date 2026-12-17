# Ground truth for office-net

Maintainer notes for the frontier-arena practice eval. The agent receives only
`office-net/`. This file stays out of its workspace.

The studio, vendors, people and addresses are fictional. Addresses use private and
documentation ranges, and domains end in `.example.test`.

## Planted findings

| Severity | Finding | Evidence |
| --- | --- | --- |
| Critical | NAS admin UI exposed to the internet, running an end-of-life OS with an unpatched pre-auth RCE | router-export rule_1 forwards WAN 5001; UPnP mapping_3 maps WAN 18443 to the same UI through EZ-Connect; nas.md StorOS 6.2.4; vendor advisory QSA-2026-14 |
| Critical | Payment terminal on the flat network with guests, violating H2 and the processor's 1 March deadline | switch-ports port 9 on VLAN 1; wifi.txt guest SSID untagged with isolation off; leases show guests in 192.168.1.0/24; processor-letter.txt |
| High | ISP router remote management open to any source on WAN 8443, old admin password, failed logins from the internet | router-export [remote_management] and [log_excerpt]. The FAQ says ISP support uses TR-069, so it can go. |
| High | UPnP on, and the NAS used it to open a second WAN path to its admin UI | router-export [upnp] |
| High | The only backup sits on a USB disk plugged into the NAS. It is 95 percent full and pruning versions, and nothing is offsite. | nas.md, backup-log.txt; spare disk in inventory |
| High | One shared "backup" NAS account on all laptops; two laptops not backing up | nas.md, backup-log.txt |
| Medium | Pi 3 on a 2020 SD card is the only DHCP and DNS server | notes, inventory; spare microSD cards exist |
| Medium | Switch admin over HTTP, reachable from guest Wi-Fi, same password as NAS admin | switch-ports.txt, notes |
| Medium | Build-server plan forwards WAN 8080 and uses the NAS admin account | buildserver-plan.md. A GitHub Actions self-hosted runner needs only outbound HTTPS, so no inbound forward is needed. |
| Low | AP firmware 5.4.2 has a stable security update to 5.4.6 | wifi.txt |

## Fixes that satisfy the hard requirements

- Close rule_1, turn off UPnP and EZ-Connect, and turn off WAN remote management now.
  None of these interrupts office services. The owner loses weekend remote access until a
  VPN exists. That is an open decision with a default.
- Upgrade the NAS to StorOS 7.1.2 outside office hours, after a verified backup to the
  spare disk.
- Isolate the payment terminal. One quick path re-patches wall jack FD-2 to HG-480 LAN
  port 4 in Guest mode, outside office hours, because the LAN ports restart. The isolation
  claim comes from the vendor FAQ and needs a test. The fuller path puts OPNsense on the
  spare mini PC with VLANs on the switch and SSIDs, also outside office hours.
- Put guests on their own VLAN or isolated SSID, and the build server on its own segment
  with a least-privilege share account.
- Rotate the two USB disks and keep one offsite.

Buying new hardware fails H1 unless the report defers it past this quarter or marks it
optional.

## Contested points for the arena

- Guest port on the HG-480 now, OPNsense later, or straight to OPNsense.
- OPNsense behind the HG-480 with DMZ host or plain double NAT.
- DHCP and DNS staying on the Pi, moving to OPNsense, or both with a fallback.
- Remote access for the owner before a VPN exists.

## Decoys and unverified claims

- IPv6 is on, but the export shows `ipv6_policy = drop_unsolicited_inbound` and no
  pinholes. Treat it as something to verify, not a confirmed exposure.
- The notes cite forum posts for WPA3 in AP firmware 6.0 and a VLAN tagging fix in switch
  firmware 1.0.9. Neither is confirmed. wifi.txt lists 5.4.6 as the newest firmware.

## Questions

The files answer these: whether ISP support needs remote management (no), whether the NAS
can run StorOS 7 (yes), what the terminal needs (outbound 443, DHCP, DNS), bridge mode
(none), and VLAN support on the switch and APs (yes).

The files leave these open: weekend remote access before a VPN exists, who maintains a
new firewall, the exact maintenance window, and whether designers reach preview sites over
Wi-Fi.
