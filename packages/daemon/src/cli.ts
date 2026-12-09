import { runDaemon } from "./daemon.ts";
import { runForwarder } from "./forwarder.ts";

const [command] = process.argv.slice(2);

const main = command === "daemon" ? runDaemon : runForwarder;
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
