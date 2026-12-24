/** Getting started, step by step (issue #874). The route itself is gettingStartedRoute in gettingStarted.ts. */
import { personDoor } from "./door";
import { gettingStartedRoute } from "./gettingStarted";

export default personDoor("/api/buzzy/getting-started", gettingStartedRoute);
