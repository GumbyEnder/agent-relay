// Desktop-only preview: do not open the workflow or write to the editor's draft.
(() => {
  if (!window.beezilla || !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)) return;
  const byId = id => document.getElementById(id);
  const list = byId("list");
  const dialog = byId("workflowHistory");
  const close = byId("historyClose");
  const status = byId("historyStatus");
  const choices = byId("historyChoices");
  const select = byId("historySelect");
  const preview = byId("historyPreview");
  let graphId, pending;

  function element(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }

  function resetPreview() {
    pending?.abort();
    pending = null;
    preview.hidden = true;
    preview.replaceChildren();
    status.textContent = "";
  }

  const validNumber = n => Number.isInteger(n) && n > 0 && n <= 2147483647;

  function renderList({ revisions }) {
    if (!Array.isArray(revisions)) throw new Error("Expected saved versions");
    if (!revisions.length) {
      status.textContent = "No saved versions are available for this workflow.";
      return;
    }
    const options = revisions.map(({ revision, created_at }) => {
      if (!validNumber(revision)) throw new Error("Invalid version");
      const time = Date.parse(created_at);
      const date = Number.isFinite(time) ? " · " + new Date(time).toLocaleString() : "";
      const option = element("option", "Version " + revision + date);
      option.value = String(revision);
      return option;
    });
    const prompt = element("option", "Choose a saved version");
    prompt.value = "";
    select.replaceChildren(prompt, ...options);
    choices.hidden = false;
    status.textContent = "Choose a saved version to preview.";
  }

  // The stored draft is not a runnable plan. Read only the display fields;
  // never project v1 into the five-kind editor, evaluate conditions or expose
  // prompts, arguments, bindings, notes or per-run data in a download.
  const legacyKinds = new Set(["agent", "skill", "model", "review", "gate"]);
  const outputs = new Map([
    ["start", ["out"]], ["trigger", ["out"]], ["agent", ["out"]], ["tool", ["out"]],
    ["decision", ["out"]], ["parallel", ["out"]], ["subflow", ["out"]],
    ["loop", ["body", "exit"]], ["approval", ["approved", "rejected"]],
    ["end", []], ["note", []],
  ]);
  const text = value => typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]+/g, " ").trim() : "";
  class PreviewError extends Error {}
  // Follow the editor's 200-step / 160-character limits, and bound rendering
  // and download separately. Never present an incomplete outline as complete.
  const maxLinks = 2000;
  const maxFileBytes = 1024 * 1024;
  function label(value) {
    if (typeof value === "string" && value.length > 160) {
      throw new PreviewError("A title or step name is too long to preview.");
    }
    return text(value);
  }

  function outline(spec) {
    const v1 = spec?.schema === "beezilla/orchestration" && spec.schemaVersion === 1;
    if (!v1 && spec && (Object.hasOwn(spec, "schema") || Object.hasOwn(spec, "schemaVersion"))) {
      throw new PreviewError("This saved format is not supported. Your draft has not changed.");
    }
    const title = label(v1 ? spec.name : spec?.title);
    if (!title || !Array.isArray(spec.nodes) || !spec.nodes.length || !Array.isArray(spec.edges)) {
      throw new PreviewError("This version has no readable workflow.");
    }
    if (spec.nodes.length > 200 || spec.edges.length > maxLinks) {
      throw new PreviewError("This preview supports up to 200 steps and 2,000 connections.");
    }
    const nodes = new Map();
    const counts = new Map();
    for (const node of spec.nodes) {
      const id = v1 ? node?.id : node?.key;
      const kind = v1 ? node?.type : node?.kind;
      if (!text(id) || nodes.has(id) ||
          (v1 ? !/^n_[A-Za-z0-9_]+$/.test(id) || !outputs.has(kind) : !legacyKinds.has(kind))) {
        throw new PreviewError("A step is missing, duplicated or unsupported. Choose another version.");
      }
      const name = label(v1 ? node.name : node.title) || (v1 ? kind : label(id));
      const flagged = v1 && (kind === "agent" || kind === "tool") && node.config?.needsApproval === true;
      nodes.set(id, { name, kind, flagged });
      counts.set(name, (counts.get(name) || 0) + 1);
    }

    const steps = [];
    for (const node of nodes.values()) {
      if (counts.get(node.name) > 1) node.name += " (step " + (steps.length + 1) + ")";
      const role = node.kind === "gate" ? "gate, approval step" : node.kind === "approval" ? "approval step"
        : node.kind + (node.flagged ? ", approval flag set" : "");
      steps.push(node.name + " (" + role + ")");
    }
    if (v1 && !nodes.has(spec.entry)) throw new PreviewError("The starting step is missing.");
    const edgeIds = new Set();
    const links = spec.edges.map(edge => {
      const from = nodes.get(v1 ? edge?.from?.node : edge?.from);
      const to = nodes.get(v1 ? edge?.to?.node : edge?.to);
      if (!from || !to) throw new PreviewError("A connection points to a missing step. Choose another version.");
      if (!v1) {
        const kind = edge.kind ?? "data";
        if (!["data", "gate", "review"].includes(kind)) throw new PreviewError("Unknown connection type.");
        return from.name + " to " + to.name + " (" + kind + ")";
      }

      const exit = edge.from.port;
      const input = edge.to.port;
      if (!text(edge.id) || edgeIds.has(edge.id) || !outputs.get(from.kind).includes(exit) ||
          ["start", "trigger", "note"].includes(to.kind) ||
          !(input === "in" || (input === "back" && to.kind === "loop")) ||
          (edge.condition != null && typeof edge.condition !== "string")) {
        throw new PreviewError("A connection is duplicated or uses an unsupported route.");
      }
      edgeIds.add(edge.id);
      const routes = [];
      if (exit === "approved" || exit === "rejected") routes.push("if " + exit);
      else if (exit !== "out") routes.push("loop " + exit);
      if (input === "back") routes.push("loop back");
      if (text(edge.condition)) routes.push("conditional");
      return from.name + " to " + to.name + (routes.length ? " (" + routes.join(", ") + ")" : "");
    });
    return { title, steps, links, entry: v1 ? nodes.get(spec.entry).name : null };
  }

  function renderPreview({ revision, spec }, number) {
    if (revision !== number) throw new Error("Invalid preview");
    const { title, steps, links, entry } = outline(spec);
    const heading = "Version " + number + ": " + title;
    const start = entry ? "Starts at: " + entry : "";
    const note = "This text file lists the title, steps and connections. It leaves out prompts, notes, settings and condition values. It cannot run or approve anything.";
    const download = element("button", "Download text outline (.txt)");
    download.type = "button";
    download.setAttribute("aria-describedby", "outlineHelp");
    const help = element("p", note);
    help.id = "outlineHelp";
    download.addEventListener("click", event => {
      if (!event.isTrusted || !dialog.open || !download.isConnected) return;
      try {
        const lines = [heading, note, start, "", "Steps", ...steps, "", "Connections",
          ...(links.length ? links : ["No connections."])];
        const blob = new Blob([lines.join("\n") + "\n"], { type: "text/plain;charset=utf-8" });
        if (blob.size > maxFileBytes) {
          status.textContent = "This outline is over 1 MB. You can still read the preview.";
          return;
        }
        const url = URL.createObjectURL(blob);
        try {
          const file = document.createElement("a");
          file.download = "workflow-version-" + number + ".txt";
          file.href = url;
          file.click();
          status.textContent = "Download requested for version " + number + ".";
        } finally {
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
      } catch {
        status.textContent = "Could not download the outline. You can still read the preview.";
      }
    });

    preview.append(element("h3", heading));
    const description = text(spec.description).slice(0, 2000);
    if (description) preview.append(element("p", description));
    if (start) preview.append(element("p", start));
    preview.append(help, download);
    for (const [label, items] of [["Steps", steps], ["Connections", links]]) {
      preview.append(element("h4", label));
      const ul = document.createElement("ul");
      for (const item of items) ul.append(element("li", item));
      preview.append(items.length ? ul : element("p", "No connections."));
    }
    preview.hidden = false;
    status.textContent = "Version " + number + " loaded. Tab to read the preview.";
  }

  async function read(number) {
    resetPreview();
    if (!dialog.open || (number !== undefined && !validNumber(number))) return;
    const controller = pending = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    status.textContent = number ? "Loading version " + number + "…" : "Loading saved versions…";
    try {
      const path = "/api/buzzy/graphs/" + graphId + "/revisions" + (number ? "/" + number : "");
      const res = await fetch(path, {
        method: "GET", mode: "same-origin", credentials: "same-origin",
        redirect: "error", cache: "no-store", signal: controller.signal,
      });
      if (pending !== controller || !dialog.open) return;
      if (res.status === 401) {
        choices.hidden = true;
        select.replaceChildren();
        close.focus();
        status.textContent = "Sign in to view saved versions.";
        return;
      }
      if (!res.ok) throw new Error("Unavailable");
      const data = await res.json();
      if (pending !== controller || !dialog.open) return;
      if (!data.ok) throw new Error("Unavailable");
      if (number) renderPreview(data, number);
      else renderList(data);
    } catch (err) {
      if (pending !== controller || !dialog.open) return;
      status.textContent = err instanceof PreviewError ? err.message : number
        ? "This version is unavailable. Choose another or reopen saved versions."
        : "Could not load saved versions. Close and reopen to try again.";
    } finally {
      clearTimeout(timer);
      if (pending === controller) pending = null;
    }
  }

  select.addEventListener("change", () => read(Number(select.value)));
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    resetPreview();
    choices.hidden = true;
    select.replaceChildren();
    byId("historyTitle").textContent = "Saved versions";
    // A save may have repainted the list while this dialog was open.
    (list.querySelector('[data-history-for="' + graphId + '"]') || byId("new")).focus();
  });

  const decorated = new WeakSet();
  function addTriggers() {
    for (const link of list.querySelectorAll("a.gl[data-g]")) {
      const id = link.getAttribute("data-g");
      if (decorated.has(link) || !/^[A-Za-z0-9_-]+$/.test(id)) continue;
      decorated.add(link);
      const title = link.firstChild?.textContent || "Untitled workflow";
      const button = element("button", "Saved versions");
      button.type = "button";
      button.className = "history-trigger";
      button.setAttribute("aria-label", "Saved versions for " + title);
      button.setAttribute("aria-controls", dialog.id);
      button.setAttribute("aria-haspopup", "dialog");
      button.setAttribute("data-history-for", id);
      button.addEventListener("click", () => {
        graphId = id;
        byId("historyTitle").textContent = "Saved versions: " + title;
        choices.hidden = true;
        select.replaceChildren();
        dialog.showModal();
        close.focus();
        read();
      });
      link.after(button);
    }
  }

  // The editor recreates these links after each save. Leave their handlers intact.
  new MutationObserver(addTriggers).observe(list, { childList: true });
  addTriggers();
})();
