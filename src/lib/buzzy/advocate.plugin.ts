/** Starts BeeZilla's own work with the server (advocateWorker.ts). A Nitro plugin: it runs once, before the first request. */
import { startAdvocate } from "./advocateWorker";

export default () => {
  startAdvocate();
};
