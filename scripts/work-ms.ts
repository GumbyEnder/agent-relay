/**
 * How many milliseconds of work a call costs, whatever else the computer is doing: several tests run at once, and waiting for one's turn is not
 * being slow. (A check that took 90 ms by itself took 324 beside three others.) For calls that end before they return.
 */
export function workMs(run: () => unknown): number {
  const from = process.cpuUsage();
  run();
  const { user, system } = process.cpuUsage(from);
  return (user + system) / 1000;
}
