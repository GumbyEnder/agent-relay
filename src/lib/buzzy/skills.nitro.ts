/** The ways of doing things a person has: their own, or from the Hive (issue #874). The route itself is skillsRoute in skills.ts. */
import { personDoor } from "./door";
import { skillsRoute } from "./skills";

export default personDoor("/api/buzzy/skills", skillsRoute);
