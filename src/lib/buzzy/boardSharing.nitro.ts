/** Sharing one board: with my business, with the world (issue #874). The route itself is boardSharingRoute in boardSharing.ts. */
import { personDoor } from "./door";
import { boardSharingRoute } from "./boardSharing";

export default personDoor("/api/buzzy/board-sharing", boardSharingRoute);
