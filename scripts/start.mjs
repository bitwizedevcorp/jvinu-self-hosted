// Starts jvinu's server (the image's command). On a jvinu Home (docker compose --profile
// home leaves the marker JVINU_HOME_FILE in the data volume) jvinu listens on port 3001,
// which only Caddy reaches on the compose network: the port the compose file publishes
// (3000) then has nothing behind it, so nobody can get around HTTPS. Anywhere else this
// changes nothing.
import { existsSync } from "node:fs";

const HOME_PORT = "3001";

const marker = process.env.JVINU_HOME_FILE;
if (marker && existsSync(marker)) process.env.PORT = HOME_PORT;

await import("../server.js");
