/** How much AI use BeeZilla may spend on its own, and what it did with it (issue #874). The route itself is advocateRoute in advocateShare.ts. */
import { personDoor } from "./door";
import { advocateRoute } from "./advocateShare";

export default personDoor("/api/buzzy/advocate", advocateRoute);
