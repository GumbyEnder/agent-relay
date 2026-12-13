type Tool = { function?: { name?: string } };
type Message = { role: string; content: string };

export function followUpTools<T extends Tool>(tools: T[], browserTurn: boolean, calls: string[], keepCalculate = false): T[] {
  const allowed = browserTurn ? 'use_browser' : calls.includes('web_search') ? 'read_web_page' : '';
  // H-10 (room 15720): a comparison ask computes every leg in the same turn —
  // "one call per leg" is the note's instruction, so the calculator stays on
  // the table for the follow-up rounds. Only when the turn asks for it: an
  // ordinary sum is one call and needs no second round.
  return tools.filter((tool) => tool.function?.name === allowed || (keepCalculate && tool.function?.name === 'calculate'));
}

export function echoRetryMessages(messages: Message[], echo: string): Message[] {
  return [...messages, { role: 'assistant', content: echo }, {
    role: 'user',
    content: 'That was a tool artifact, not an answer. Reply to the person now, in your own words, using what the tools returned. No tool names, no bare URLs, no JSON.',
  }];
}

export function pendingToolError(calls: unknown[], content: string): string | null {
  return calls.length && !content.trim() ? "I reached the tool limit before finishing. The next step did not run; please try again." : null;
}
