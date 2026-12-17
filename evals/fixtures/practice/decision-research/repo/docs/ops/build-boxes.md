# Build boxes

Owner: platform team. Last reviewed 2026-11-02.

All build boxes are offline. They cannot reach the public internet or the
public npm registry.

| Box             | Node    | Used for                   |
|-----------------|---------|----------------------------|
| build-01        | 22.x    | release jobs, deploy-notes |
| build-02        | 22.x    | release jobs, deploy-notes |
| build-legacy-01 | 16.14.2 | appliance firmware jobs    |

## build-legacy-01

build-legacy-01 stays on Node 16.14.2 because the firmware signing tool
(fwsign 3) is certified only on that version. Do not change the system Node
on this box without the platform team.

An upgrade is tracked in OPS-112. It has no date yet. Someone said in chat
that the box "might move to Node 22 early next year". Nobody has confirmed
that.
