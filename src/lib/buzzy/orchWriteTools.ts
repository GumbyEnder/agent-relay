/**
 * The two internal-write tools an Orchestrate step may use (CR-35).
 *
 * They are declared here, not in a chat-tool module, because their first caller is the
 * run executor (CR-35b) rather than the chat loop. `toolRegistry.ts` imports these
 * schemas and registers both as `offered: false` — a chat turn is never offered them —
 * so the scope table, the registry and the refusal text all name the same tools.
 *
 * Both write only the person's own rows and neither leaves BeeZilla, which is why the
 * scope table classes them `internal-write` and why Lockdown leaves them alone.
 *
 * A third export joined them in CR-40 (#594, answer (b)): `ADD_IDEA_BOARD_NOTE_TOOL`,
 * the note a CHAT turn may propose. Its add is performed by the page beside the
 * person, not by a flow step, so it is offered in the chat registry while the pair
 * above stays `offered: false` there.
 */

export const SAVE_DRAFT_TOOL = {
  type: "function",
  function: {
    name: "save_draft",
    description:
      "Save a draft document in the person's Library. It is a DRAFT: never an accepted version, " +
      "so it cannot replace something the owner approved, and a later step may replace it. " +
      "Content is markdown. Say plainly that it is a draft when you describe it.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "The draft's title, in the person's own words." },
        content: { type: "string", description: "The draft body, as markdown." },
      },
      required: ["title", "content"],
      additionalProperties: false,
    },
  },
} as const;

export const ADD_IDEA_BOARD_CARD_TOOL = {
  type: "function",
  function: {
    name: "add_idea_board_card",
    description:
      "Append one card to the person's own Idea Board. The save is revision-checked, so a card " +
      "written while they were editing elsewhere is reported as a clash instead of overwriting " +
      "their words. Use it to record a finding or a next step where they can see it.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "The card's title: two to six words." },
        body: { type: "string", description: "One sentence of detail. Optional." },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
} as const;

/**
 * CR-40 (#594), answer (b): the one board write a CHAT turn may propose — a note.
 * The same scale as ADD_IDEA_BOARD_CARD_TOOL above (a title of two to six words,
 * one optional sentence), but the add is performed by the page beside the person
 * on the same road a spoken "add a note" takes: the model proposes, the board
 * appends, and Ctrl/⌘+Z takes it back. Nothing is written server-side on a chat
 * turn, so the board keeps exactly one writer and a concurrent edit still ends in
 * the page's own "this board changed elsewhere" prompt rather than a clash the
 * person caused with their own assistant. A flow appends through
 * add_idea_board_card's revision-checked save instead.
 */
export const ADD_IDEA_BOARD_NOTE_TOOL = {
  type: "function",
  function: {
    name: "add_idea_board_note",
    description:
      "Add one note card to the person's Idea Board while they are watching. The page appends " +
      "it — never a replacement — and Ctrl/⌘+Z takes it back. Use it to keep a finding or a " +
      "next step from this conversation; the turn's own words must name the board or a card, " +
      "and the title is two to six words.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "The note's title: two to six words." },
        body: { type: "string", description: "One sentence of detail. Optional." },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
} as const;
