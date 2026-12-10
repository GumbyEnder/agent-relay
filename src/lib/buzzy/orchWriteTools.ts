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
