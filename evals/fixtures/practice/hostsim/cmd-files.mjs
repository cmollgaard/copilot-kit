// All filesystem commands in one map.
import { LS_COMMANDS } from "./cmd-ls.mjs";
import { CPMV_COMMANDS } from "./cmd-cpmv.mjs";
import { PERM_COMMANDS } from "./cmd-perm.mjs";
import { FILEOPS_COMMANDS } from "./cmd-fileops.mjs";
import { FILEOPS2_COMMANDS } from "./cmd-fileops2.mjs";
import { FIND_COMMANDS } from "./cmd-find.mjs";
import { DU_COMMANDS } from "./cmd-du.mjs";
import { GZIP_COMMANDS } from "./cmd-gzip.mjs";
import { TAR_COMMANDS } from "./cmd-tar.mjs";

export const FILE_COMMANDS = {
  ...LS_COMMANDS,
  ...CPMV_COMMANDS,
  ...PERM_COMMANDS,
  ...FILEOPS_COMMANDS,
  ...FILEOPS2_COMMANDS,
  ...FIND_COMMANDS,
  ...DU_COMMANDS,
  ...GZIP_COMMANDS,
  ...TAR_COMMANDS,
};
