/** What BeeZilla asked and what the person said (issue #874). The route itself is approvalsRoute in approvals.ts. */
import { personDoor } from "./door";
import { approvalsRoute } from "./approvals";

export default personDoor("/api/buzzy/approvals", approvalsRoute);
