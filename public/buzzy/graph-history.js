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

  function renderPreview({ revision, spec }, number) {
    if (revision !== number || !spec?.title || !Array.isArray(spec.nodes) || !Array.isArray(spec.edges)) {
      throw new Error("Invalid preview");
    }
    const names = new Map(spec.nodes.map(node => [node.key, node.title || node.key]));
    const steps = document.createElement("ul");
    const links = document.createElement("ul");
    for (const node of spec.nodes) steps.append(element("li", names.get(node.key) + " (" + node.kind + ")"));
    for (const edge of spec.edges) {
      links.append(element("li", names.get(edge.from) + " to " + names.get(edge.to) + " (" + edge.kind + ")"));
    }
    preview.append(element("h3", "Version " + number + ": " + spec.title));
    if (spec.description) preview.append(element("p", spec.description));
    preview.append(element("h4", "Steps"), steps, element("h4", "Connections"));
    preview.append(spec.edges.length ? links : element("p", "No connections."));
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
    } catch {
      if (pending !== controller || !dialog.open) return;
      status.textContent = number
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
