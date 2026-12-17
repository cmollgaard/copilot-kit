# Notes for whoever comes next

Freelance admin, last updated in April before handover. Some of this is from memory.

- The router is the ISP's box. Remote management on WAN port 8443 is on. I think the ISP
  asked for it during the outage in 2021. Check with them whether they still need it.
- UPnP is on because video calls on the meeting-room TV kept dropping.
- The owner wanted files from home, so I forwarded 5001 to the NAS. We should move to a VPN
  some day.
- Pi-hole on the Raspberry Pi does DHCP and DNS for everything. If it dies, nobody gets an
  address. The SD card is from 2020.
- The switch can do VLANs. I never got round to it. Someone on a forum said switch firmware
  1.0.9 fixes a VLAN tagging bug. I haven't checked the release notes.
- Someone on the Aerolux forum says AP firmware 6.0 adds WPA3. It wasn't released when I
  looked.
- I bought the Arkon N5 mini PC to run OPNsense as our own firewall. Never installed it.
  The HG-480 can't do bridge mode, so it would be double NAT or the DMZ host option.
- There's a spare 12 TB USB disk in the office manager's drawer. The idea was to swap the
  backup disks and take one home every week.
- IPv6 is on by default from the ISP. I haven't looked at it. It might be a hole.
- All the laptops use the "backup" NAS account. Lazy, I know.
- The guest Wi-Fi is just a second SSID on the same network.
- Switch admin password is the same as the NAS admin password.
