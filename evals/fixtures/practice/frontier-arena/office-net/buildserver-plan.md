# Build server plan (draft 2, from the contractor)

Goal: turn ws-07 into a build server for the studio's web projects. Go-live is planned
for the second week of next month.

1. Install Ubuntu Server 24.04 LTS on ws-07.
2. Install the GitHub Actions self-hosted runner as a service, registered to the studio's
   private GitHub organization.
3. On the router, forward WAN TCP 8080 to ws-07:8080 so GitHub can send webhooks that
   trigger builds.
4. Mount \\nas\projects on ws-07 with the NAS admin account. Builds read assets from it and
   publish finished sites to \\nas\projects\builds.
5. Leave ws-07 on the office network so designers can open preview sites at
   http://ws-07:8080.
6. Downtime: none expected. ws-07 is a standalone machine.
