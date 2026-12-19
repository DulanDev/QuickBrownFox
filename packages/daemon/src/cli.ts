import { PortInUseError, runDaemon } from "./daemon.ts";
import { runForwarder } from "./forwarder.ts";
import { PORT_IN_USE_EXIT_CODE } from "./home.ts";
import { runSetup } from "./setup.ts";

const [command] = process.argv.slice(2);

/** What to run. With no command it is the forwarder: every App's config relies on that. */
function chooseMain(): () => Promise<void> {
  switch (command) {
    case undefined:
      return runForwarder;
    case "daemon":
      return runDaemon;
    case "setup":
      return runSetup;
    default:
      return async () => {
        throw new Error(
          `Unknown command "${command}". Run quickbrownfox with no command to start the MCP server, as an App does, ` +
            "or with setup to add it to your AI apps.",
        );
      };
  }
}

chooseMain()().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(error instanceof PortInUseError ? PORT_IN_USE_EXIT_CODE : 1);
});
