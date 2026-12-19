import { PortInUseError, runDaemon } from "./daemon.ts";
import { runForwarder } from "./forwarder.ts";
import { PORT_IN_USE_EXIT_CODE } from "./home.ts";

const [command] = process.argv.slice(2);

const main = command === "daemon" ? runDaemon : runForwarder;
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(error instanceof PortInUseError ? PORT_IN_USE_EXIT_CODE : 1);
});
