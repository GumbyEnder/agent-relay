/**
 * A server whose log nobody reads any more goes on. When whoever started it is gone (the app's window closed, `| head` had enough), each line fails
 * with EPIPE. Two lines at the same moment, and Node reports the second failure as an uncaught error; the server logs that, which fails again, for
 * ever: it hung at full speed for two hours and answered nobody. A line that nobody reads is dropped. A Nitro plugin: it runs once, before anything.
 */
export default () => {
  for (const s of [process.stdout, process.stderr]) s.on("error", () => { /* nobody is there to be told */ });
};
