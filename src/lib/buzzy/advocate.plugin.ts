/** Starts BeeZilla's own work with the server (advocateWorker.ts), and ends it with the server. A Nitro plugin: it runs once, before the first request. */
import { startAdvocate, stopAdvocate } from "./advocateWorker";

export default () => {
  startAdvocate();
  // The server closes its door when it is told to stop, and ends once nothing is going on any more. So no round starts
  // after that, and one that is under way ends before its next step. Somebody else takes it up where it was.
  process.once("SIGTERM", () => {
    stopAdvocate();
    // Listening for the signal takes away what it does by itself. Where nobody else ends the server (srvx leaves that out
    // when CI is set), it would go on for ever: so then the signal is sent again, and does it.
    if (!process.listenerCount("SIGTERM")) process.kill(process.pid, "SIGTERM");
  });
};
