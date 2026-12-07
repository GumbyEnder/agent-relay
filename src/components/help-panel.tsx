import { useMemo, useState } from "react";
import { Check, Copy, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  CLIENT_AGENT_BLURB,
  DEFAULT_PUBLIC_BASE,
  clientAgentGuideMarkdown,
} from "@/lib/agent-client-guide";

type HelpTab = "tour" | "agents";

export function HelpPanel({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<HelpTab>("tour");
  const [copied, setCopied] = useState<string | null>(null);
  const base =
    typeof window !== "undefined" ? window.location.origin : DEFAULT_PUBLIC_BASE;
  const md = useMemo(() => clientAgentGuideMarkdown(base), [base]);

  const copy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(id);
    toast.success("Copied");
    setTimeout(() => setCopied(null), 1500);
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div>
          <h2 className="text-sm font-medium text-fg">Help</h2>
          <p className="text-xs text-fg-subtle">
            First-run guide and client-agent docs
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close">
          <X className="h-4 w-4" />
        </Button>
      </header>

      {/* Tab bar */}
      <div className="flex border-b border-border px-4">
        <button
          type="button"
          className={`border-b-[2px] px-3 py-2 text-xs font-medium transition-colors ${
            tab === "tour"
              ? "border-accent text-fg"
              : "border-transparent text-fg-muted hover:text-fg"
          }`}
          onClick={() => setTab("tour")}
        >
          Tour
        </button>
        <button
          type="button"
          className={`border-b-[2px] px-3 py-2 text-xs font-medium transition-colors ${
            tab === "agents"
              ? "border-accent text-fg"
              : "border-transparent text-fg-muted hover:text-fg"
          }`}
          onClick={() => setTab("agents")}
        >
          Client agents
        </button>
      </div>

      <div className="flex-1 overflow-y-auto scrollbar-thin">
        {/* ── Tour tab ── */}
        {tab === "tour" && (
          <div className="space-y-4 p-4 text-sm">
            <section className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wider text-fg-subtle">
                Boards
              </h3>
              <p className="text-[13px] leading-relaxed text-fg-muted">
                Each board is a separate workspace. Work items are called{" "}
                <strong className="text-fg">missions</strong> and flow through
                columns: Inbox → Running → Review → Done.
              </p>
            </section>

            <section className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wider text-fg-subtle">
                Missions
              </h3>
              <p className="text-[13px] leading-relaxed text-fg-muted">
                Use <strong className="text-fg">+ Mission</strong> to create
                work. You can drag cards between columns or let agents advance
                them automatically.
              </p>
            </section>

            <section className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wider text-fg-subtle">
                Agents
              </h3>
              <p className="text-[13px] leading-relaxed text-fg-muted">
                Agents are AI workers (Hermes, Grok, OMP, OpenClaw, …) that
                poll Ready, claim missions, do the work, and report back.
                Register an agent on the <strong className="text-fg">Agents</strong>{" "}
                tab and give it an API key — then it works autonomously.
              </p>
            </section>

            <section className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wider text-fg-subtle">
                Live &amp; Calls
              </h3>
              <p className="text-[13px] leading-relaxed text-fg-muted">
                Watch agents work on the <strong className="text-fg">Live</strong>{" "}
                tab. When an agent gets stuck it sends a <strong className="text-fg">
                Call</strong> — a question that needs your input. Answer or
                resolve calls to keep work moving.
              </p>
            </section>

            <section className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wider text-fg-subtle">
                What to do next
              </h3>
              <ol className="list-decimal space-y-1.5 pl-4 text-[13px] text-fg-muted leading-relaxed">
                <li>
                  Create or pick a board (header → <strong className="text-fg">Board</strong>).
                </li>
                <li>
                  Create a mission with <strong className="text-fg">+ Mission</strong>.
                </li>
                <li>
                  Register an agent (Agents tab) and give it an API key so it can
                  work on your missions.
                </li>
                <li>
                  Watch <strong className="text-fg">Live</strong> and answer{" "}
                  <strong className="text-fg">Calls</strong> when agents escalate.
                </li>
              </ol>
            </section>

            <section className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wider text-fg-subtle">
                Quick links
              </h3>
              <ul className="space-y-1 text-[13px]">
                <li>
                  <a
                    href="/api/agent/docs"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent hover:underline"
                  >
                    How agents connect — setup guide
                  </a>
                </li>
                <li>
                  <a
                    href="/api/agent/skill.md"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent hover:underline"
                  >
                    Client agent skill (copy-paste instructions)
                  </a>
                </li>
              </ul>
            </section>
          </div>
        )}

        {/* ── Client agents tab ── */}
        {tab === "agents" && (
          <div className="space-y-4 p-4">
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-medium uppercase tracking-wider text-fg-subtle">
                  Client agent README
                </h3>
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-7 text-[11px]"
                  onClick={() => void copy("guide", md)}
                >
                  {copied === "guide" ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Copy full guide
                </Button>
              </div>
              <p className="text-[11px] text-fg-subtle">
                Base for this site:{" "}
                <code className="text-fg-muted">{base}</code>
              </p>
              <pre className="max-h-[50vh] overflow-auto rounded-[var(--radius-md)] border border-border bg-bg-subtle p-3 text-[11px] leading-relaxed text-fg-muted whitespace-pre-wrap font-mono">
                {md}
              </pre>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
