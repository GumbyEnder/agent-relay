/**
 * How much AI use BeeZilla may spend on its own, and what it did with it (issue #874). The routes themselves
 * are advocateRoute in advocateShare.ts and safetyRoute in safetyCheck.ts (which uses the first, so they meet here).
 */
import { personDoor, type PersonRoute } from "./door";
import { advocateRoute } from "./advocateShare";
import { safetyRoute } from "./safetyCheck";

const route: PersonRoute = (sql, userId, method, rest, ...more) => (rest === "safety" ? safetyRoute : advocateRoute)(sql, userId, method, rest, ...more);
export default personDoor("/api/buzzy/advocate", route);
