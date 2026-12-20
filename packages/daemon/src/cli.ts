import { AlreadyRunningError, PortInUseError, runDaemon } from "./daemon.ts";
import { runDoctor } from "./doctor.ts";
import { runForwarder } from "./forwarder.ts";
import { ALREADY_RUNNING_EXIT_CODE, PORT_IN_USE_EXIT_CODE } from "./home.ts";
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
    case "doctor":
      return runDoctor;
    default:
      return async () => {
        throw new Error(
          `Unknown command "${command}". Run quickbrownfox with no command to start the MCP server, as an App does, ` +
            "with setup to add it to your AI apps, or with doctor to find out why it doesn't connect.",
        );
      };
  }
}

chooseMain()().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  if (error instanceof PortInUseError) process.exit(PORT_IN_USE_EXIT_CODE);
  process.exit(error instanceof AlreadyRunningError ? ALREADY_RUNNING_EXIT_CODE : 1);
});
