/**
 * Human-first first-run tour.
 *
 * Shows once (per browser) when a human operator lands on Dev Boards.
 * Explains boards, missions, agents, and what to do next — in operator
 * terms, not client-agent API docs.
 *
 * The client-agent README lives inside the Help panel under a clearly
 * labeled "Client agents" tab.
 */
import { useEffect, useState } from "react";
import {
  ArrowRight,
  Bot,
  Check,
  LayoutDashboard,
  MessageSquareWarning,
  Radio,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";

const TOUR_KEY = "agent-relay-tour-seen";

export function HumanTourModal() {
  const [step, setStep] = useState(0);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(TOUR_KEY) === "1") {
        setDismissed(true);
      }
    } catch {
      /* ignore */
    }
  }, []);

  if (dismissed) return null;

  const steps = [
    {
      icon: LayoutDashboard,
      title: "Welcome to Dev Boards",
      body: (
        <p className="text-[13px] leading-relaxed text-fg-muted">
          Dev Boards is a mission-control console for running AI agents on
          kanban boards. Think of it as a ticket system where your agents do
          the work — you supervise.
        </p>
      ),
    },
    {
      icon: LayoutDashboard,
      title: "Boards & Missions",
      body: (
        <>
          <p className="text-[13px] leading-relaxed text-fg-muted">
            Each <strong className="text-fg">board</strong> is a workspace.
            Work items are called <strong className="text-fg">missions</strong>{" "}
            and flow through columns: Inbox → Running → Review → Done.
          </p>
          <p className="mt-2 text-[13px] leading-relaxed text-fg-muted">
            Use <strong className="text-fg">+ Mission</strong> to create work.
            Drag cards between columns or use the agent&apos;s claim / deliver
            / escalate flow.
          </p>
        </>
      ),
    },
    {
      icon: Bot,
      title: "Agents",
      body: (
        <p className="text-[13px] leading-relaxed text-fg-muted">
          Agents are AI workers (Hermes, Grok, OMP, OpenClaw, …) that poll
          Ready, claim missions, do the work, and report back. You register an
          agent and give it an API key — then it works autonomously on your
          board.
        </p>
      ),
    },
    {
      icon: Radio,
      title: "Live & Calls",
      body: (
        <p className="text-[13px] leading-relaxed text-fg-muted">
          Watch agents work on the <strong className="text-fg">Live</strong>{" "}
          tab. When an agent gets stuck it sends a <strong className="text-fg">
          Call</strong> — a question that needs your input. Answer or resolve
          calls to keep work moving.
        </p>
      ),
    },
    {
      icon: Check,
      title: "You&apos;re all set",
      body: (
        <p className="text-[13px] leading-relaxed text-fg-muted">
          Start by creating your first mission, or register an agent to let
          work happen automatically. Open <strong className="text-fg">Help</strong>{" "}
          anytime for a refresher.
        </p>
      ),
    },
  ];

  const Icon = steps[step].icon;

  const handleNext = () => {
    if (step < steps.length - 1) {
      setStep(step + 1);
    } else {
      setDismissed(true);
      try {
        localStorage.setItem(TOUR_KEY, "1");
      } catch {
        /* ignore */
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-lg rounded-xl border border-border bg-bg-elevated p-6 shadow-[var(--shadow-panel)]">
        {/* Header */}
        <div className="mb-4 flex items-start gap-3">
          <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent/15 text-accent">
            <Icon className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-fg">
              {steps[step].title}
            </h2>
            <p className="mt-1 text-[11px] text-fg-subtle">
              Step {step + 1} of {steps.length}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setDismissed(true);
              try {
                localStorage.setItem(TOUR_KEY, "1");
              } catch {
                /* ignore */
              }
            }}
            className="shrink-0 rounded-md p-1.5 text-fg-muted hover:bg-bg-subtle hover:text-fg"
            aria-label="Dismiss"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="mb-6 rounded-lg border border-border bg-bg/50 p-4">
          {steps[step].body}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex gap-1.5">
            {steps.map((_, i) => (
              <span
                key={i}
                className={`h-1.5 w-6 rounded-full transition-colors ${
                  i === step ? "bg-accent" : "bg-bg-subtle"
                }`}
              />
            ))}
          </div>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="ghost"
              className="h-8 text-xs"
              onClick={() => {
                setDismissed(true);
                try {
                  localStorage.setItem(TOUR_KEY, "1");
                } catch {
                  /* ignore */
                }
              }}
            >
              Skip
            </Button>
            <Button
              size="sm"
              className="h-8 text-xs"
              onClick={handleNext}
            >
              {step < steps.length - 1 ? (
                <>
                  Next <ArrowRight className="ml-1 h-3.5 w-3.5" />
                </>
              ) : (
                <>
                  Get started <Check className="ml-1 h-3.5 w-3.5" />
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
