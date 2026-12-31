/**
 * #225 — the board owner adds the first agent, and its key comes from here.
 *
 * The activation gap after F3 (#495) created every new account a board: the
 * board had three jobs and no agent, and the only way to get a key was to ask
 * an operator. `requireManageKeysOnBoard` has always allowed the owner of the
 * board to mint (test:owner-keys pins that), so the missing piece was a place
 * in the product where that owner could do it without knowing the console's
 * Agents panel exists.
 *
 * This card is that place. It shows on a concrete board that has no agents, and
 * it does the whole cold start in one pass: register the agent on *this* board
 * and mint its `ark_` key in the same request (`POST /agents` with
 * `issueKey: true`).
 *
 * Two rules the rest of the product depends on:
 *
 *  · The full secret is shown exactly once, in this component's memory. It is
 *    never stored, never re-fetched, and dropped the moment the person says
 *    they saved it. The server only returns it from the create call; list and
 *    reveal are deliberately not used here.
 *  · A person who does not own this board sees nothing. The server refuses the
 *    mint anyway (`requireManageKeysOnBoard`), and showing a button that 403s
 *    would be the old ask-an-operator experience in a different costume.
 */
import { useState, type FormEvent } from "react";
import {
  ArrowRight,
  Bot,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Plus,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { agentApi } from "@/lib/api-client";
import { useBoard } from "@/lib/store";
import type { HarnessKind } from "@/lib/types";
import { HARNESS_LABELS } from "@/lib/types";

const harnesses = Object.keys(HARNESS_LABELS) as HarnessKind[];

/** The human-readable guide the key panel links to; same page agents get. */
const DOCS_HREF = "/api/agent/docs";

type Step = "form" | "key" | "connect";

/**
 * Clipboard, with an honest fallback: an https page has `navigator.clipboard`,
 * but a locally served board over plain http may not. Failing silently would
 * leave the person believing the key is on their clipboard when it is not.
 */
async function copyText(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
    return;
  } catch {
    /* fall through to the selection fallback */
  }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    if (!ok) throw new Error("copy refused");
    toast.success(`${what} copied`);
  } catch {
    toast.error("Copy failed — select the text and copy it by hand");
  }
}

export function FirstAgentWizard({
  projectId,
  boardName,
  connectedAgents,
}: {
  projectId: string;
  boardName: string;
  /** Non-demo agents whose boardIds include this board. */
  connectedAgents: number;
}) {
  const [dismissed, setDismissed] = useState(false);
  const [step, setStep] = useState<Step>("form");
  const [name, setName] = useState("");
  const [harness, setHarness] = useState<HarnessKind>("hermes");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [agentName, setAgentName] = useState("");
  const [snippet, setSnippet] = useState("");
  const [copiedKey, setCopiedKey] = useState(false);

  // The board gained an agent somewhere else (or this card already finished):
  // stay out of the way. Once `step` has moved on the card owns the screen
  // until the person dismisses it — unmounting here would lose the one secret.
  if (dismissed) return null;
  if (connectedAgents > 0 && step === "form") return null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      // One request: the agent exists on this board and its key is issued to
      // it. If the mint is refused the response still carries `agent`, so the
      // `keyError` is reported rather than pretending nothing happened.
      const res = await agentApi.registerAgent({
        name: trimmed,
        harness,
        role: "client",
        projectId,
        issueKey: true,
      });
      setAgentName(res.agent?.name ?? trimmed);
      if (res.key && typeof res.key.secret === "string" && res.key.secret) {
        setSecret(res.key.secret);
        setStep("key");
        setName("");
        // The strip/roster are driven by the shared snapshot; refresh so the
        // new agent appears while the person is still looking at the key.
        void useBoard.getState().refresh();
        try {
          const connect = await agentApi.connect(projectId);
          setSnippet(connect.snippet);
        } catch {
          // The key is the important part; the commands have a docs link.
          setSnippet("");
        }
      } else {
        setError(
          res.keyError ??
            "The agent was created, but no key was issued for this board.",
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the agent");
    } finally {
      setBusy(false);
    }
  }

  const label = "mb-1 block text-[10px] font-medium uppercase tracking-wider text-fg-subtle";
  const field =
    "flex h-8 w-full rounded-[var(--radius-sm)] bg-bg-subtle px-2.5 text-xs text-fg shadow-[var(--shadow-border)] outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

  return (
    <section
      aria-label="Add your first agent"
      data-testid="first-agent-wizard"
      data-step={step}
      className="shrink-0 border-b border-border bg-accent/5 px-3 py-3 sm:px-4"
    >
      <div className="mx-auto flex max-w-4xl flex-col gap-3">
        {step === "form" && (
          <>
            <div className="flex items-start gap-3">
              <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent/15 text-accent">
                <Bot className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-medium text-fg">
                  Add an agent to {boardName}
                </h2>
                <p className="mt-0.5 text-xs text-fg-muted">
                  Create it here and its key is issued in the same step. The key
                  is shown once — paste it into the machine that runs the agent.
                </p>
              </div>
            </div>

            <form
              className="flex flex-col gap-2 sm:flex-row sm:items-end"
              onSubmit={(e) => void submit(e)}
            >
              <div className="min-w-0 flex-1">
                <label className={label} htmlFor="first-agent-name">
                  Agent name
                </label>
                <Input
                  id="first-agent-name"
                  placeholder="forge"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="off"
                  required
                  className="h-8 text-xs"
                />
              </div>
              <div className="min-w-0 sm:w-44">
                <label className={label} htmlFor="first-agent-harness">
                  Harness
                </label>
                <select
                  id="first-agent-harness"
                  className={field}
                  value={harness}
                  onChange={(e) => setHarness(e.target.value as HarnessKind)}
                >
                  {harnesses.map((h) => (
                    <option key={h} value={h}>
                      {HARNESS_LABELS[h]}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                type="submit"
                size="sm"
                className="h-8 shrink-0"
                disabled={busy || !name.trim()}
              >
                <Plus className="h-3.5 w-3.5" />
                {busy ? "Creating…" : "Add agent & create key"}
              </Button>
            </form>

            {error && (
              <p
                role="alert"
                className="rounded-[var(--radius-sm)] border border-status-blocked/40 bg-status-blocked/10 px-2.5 py-2 text-[11px] text-fg"
              >
                {error}{" "}
                <a
                  href={DOCS_HREF}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-accent hover:underline"
                >
                  Setup guide
                </a>
              </p>
            )}

            <p className="text-[11px] text-fg-subtle">
              Not sure what an agent is?{" "}
              <a
                href={DOCS_HREF}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-accent hover:underline"
              >
                How agents connect
                <ExternalLink className="h-3 w-3" />
              </a>
            </p>
          </>
        )}

        {step === "key" && secret && (
          <>
            <div className="flex items-start gap-3">
              <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-status-human/15 text-status-human">
                <KeyRound className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-medium text-fg">
                  Key for {agentName} — copy it now
                </h2>
                <p className="mt-0.5 text-xs text-fg-muted">
                  This is the only time the full key is shown. It is not stored
                  anywhere you can read it back from this screen.
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <code
                data-testid="first-agent-secret"
                className="min-w-0 flex-1 break-all rounded-[var(--radius-sm)] border border-status-human/40 bg-bg px-2.5 py-2 font-mono text-[11px] text-fg"
              >
                {secret}
              </code>
              <Button
                size="sm"
                variant="secondary"
                className="h-8 shrink-0"
                onClick={async () => {
                  await copyText(secret, "Key");
                  setCopiedKey(true);
                }}
              >
                {copiedKey ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedKey ? "Copied" : "Copy key"}
              </Button>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <a
                href={DOCS_HREF}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
              >
                How to connect an agent — setup guide
                <ExternalLink className="h-3 w-3" />
              </a>
              <Button
                size="sm"
                className="h-8 shrink-0"
                onClick={() => {
                  // The point of "once": drop it from memory as we leave.
                  setSecret(null);
                  setStep("connect");
                }}
              >
                I saved the key
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </>
        )}

        {step === "connect" && (
          <>
            <div className="flex items-start gap-3">
              <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-status-ready/15 text-status-ready">
                <Check className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-medium text-fg">
                  {agentName} is on {boardName}
                </h2>
                <p className="mt-0.5 text-xs text-fg-muted">
                  Paste these into the machine that runs the agent. The key you
                  copied goes in <code className="text-fg">ARK</code>.
                </p>
              </div>
            </div>

            {snippet ? (
              <div className="flex flex-col gap-2">
                <pre className="max-h-56 overflow-auto rounded-[var(--radius-sm)] border border-border bg-bg px-2.5 py-2 font-mono text-[11px] leading-relaxed text-fg-muted scrollbar-thin">
                  {snippet}
                </pre>
                <div>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-8"
                    onClick={() => void copyText(snippet, "Commands")}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Copy commands
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-[11px] text-fg-subtle">
                The commands are on the board&apos;s Agents → Guide tab, and in
                the{" "}
                <a
                  href={DOCS_HREF}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent hover:underline"
                >
                  setup guide
                </a>
                .
              </p>
            )}

            <div className="flex items-center justify-end">
              <Button
                size="sm"
                className="h-8"
                onClick={() => setDismissed(true)}
              >
                Done
              </Button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
