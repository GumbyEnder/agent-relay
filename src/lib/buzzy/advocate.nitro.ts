/**
 * How much AI use BeeZilla may spend on its own, and what it did with it (issue #874). The routes themselves
 * are advocateRoute in advocateShare.ts, safetyRoute in safetyCheck.ts and checkupRoute in hiveCheckup.ts (which use the first, so they meet here).
 */
import { personDoor, type PersonRoute } from "./door";
import { advocateRoute } from "./advocateShare";
import { checkupRoute } from "./hiveCheckup";
import { safetyRoute } from "./safetyCheck";

const route: PersonRoute = (sql, userId, method, rest, ...more) => (rest === "safety" ? safetyRoute : rest === "checkup" ? checkupRoute : advocateRoute)(sql, userId, method, rest, ...more);
export default personDoor("/api/buzzy/advocate", route);
