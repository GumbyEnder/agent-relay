/** Privacy notes at the side of the Idea Board (issue #874). The route itself is privacyNotesRoute in privacyNotes.ts. */
import { personDoor } from "./door";
import { privacyNotesRoute } from "./privacyNotes";

export default personDoor("/api/buzzy/privacy-notes", privacyNotesRoute);
