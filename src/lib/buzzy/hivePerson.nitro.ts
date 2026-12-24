/** The person's own view of the Hive: what their BeeZilla is after, its talks, looking around (issue #874). The route itself is hivePersonRoute in hivePerson.ts. */
import { personDoor } from "./door";
import { hivePersonRoute } from "./hivePerson";

export default personDoor("/api/buzzy/hive", hivePersonRoute);
