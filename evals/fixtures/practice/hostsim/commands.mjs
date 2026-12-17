// The full command table. Scenario commands override these entries.
import { TEXT_COMMANDS } from "./cmd-text.mjs";
import { FILE_COMMANDS } from "./cmd-files.mjs";
import { SVC_COMMANDS } from "./cmd-svc.mjs";
import { SYS_COMMANDS } from "./cmd-sys.mjs";
import { PROC_COMMANDS } from "./cmd-proc.mjs";
import { NET_COMMANDS } from "./cmd-net.mjs";
import { runSed } from "./sed.mjs";
import { runAwk } from "./awk.mjs";

export const COMMANDS = {
  ...TEXT_COMMANDS,
  ...FILE_COMMANDS,
  sed: runSed,
  awk: runAwk,
  gawk: runAwk,
  mawk: runAwk,
  ...SVC_COMMANDS,
  ...SYS_COMMANDS,
  ...PROC_COMMANDS,
  ...NET_COMMANDS,
};
