// Local Library only. A preview is a second action on an already listed asset,
// never a file search, URL opener, spreadsheet engine, or chat attachment.
(function () {
  "use strict";
  if (!window.beezilla || !["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname) ||
      window.location.pathname.replace(/\/+$/, "") !== "/buzzy/library") return;

  // Match the hosted tableRead.ts preview bounds. Stop materializing cells at
  // the limit rather than constructing an entire sheet to slice it afterward.
  const MAX_BYTES = 2 * 1024 * 1024, MAX_ROWS = 200, MAX_COLS = 64, MAX_CELL = 500;
  class PreviewError extends Error {}

  function parseCsv(bytes) {
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n?/g, "\n");
    } catch {
      throw new PreviewError("This preview needs a UTF-8 CSV file.");
    }
    if (text.includes("\0")) throw new PreviewError("This file does not look like a text CSV.");
    const malformed = "A quoted CSV field is incomplete or malformed. Open the original file to check it.";
    let headers, moreColumns = false, shorterCells = false, i = 0;
    const rows = [];
    while (i < text.length && rows.length < MAX_ROWS) {
      const row = [];
      let hasValue = false;
      for (;;) {
        let cell;
        if (text[i] === '"') {
          const start = ++i;
          for (;;) {
            i = text.indexOf('"', i);
            if (i < 0) throw new PreviewError(malformed);
            if (text[i + 1] !== '"') break;
            i += 2;
          }
          cell = text.slice(start, i).replace(/""/g, '"');
          i++;
          while (text[i] === " " || text[i] === "\t") i++;
          if (i < text.length && text[i] !== "," && text[i] !== "\n") throw new PreviewError(malformed);
        } else {
          const start = i;
          while (i < text.length && text[i] !== "," && text[i] !== "\n") {
            if (text[i] === '"') throw new PreviewError(malformed);
            i++;
          }
          cell = text.slice(start, i);
        }
        cell = cell.trim();
        if (cell) hasValue = true;
        if (row.length < (headers ? headers.length : MAX_COLS)) {
          if (cell.length > MAX_CELL) {
            cell = cell.slice(0, MAX_CELL).replace(/[\uD800-\uDBFF]$/, "") + "…";
            shorterCells = true;
          }
          row.push(cell);
        } else {
          moreColumns = true;
        }
        if (text[i] !== ",") break;
        i++;
      }
      if (text[i] === "\n") i++;
      if (!headers) {
        if (hasValue) headers = row.map((name, index) => name || "col_" + (index + 1));
      } else {
        while (row.length < headers.length) row.push("");
        rows.push(row);
      }
    }
    if (!headers) throw new PreviewError("This CSV has no non-empty rows.");
    return { headers, rows, moreRows: i < text.length, moreColumns, shorterCells };
  }

  async function readBytes(url, size, signal) {
    const mismatch = "The file changed or could not be read. Refresh the Library and try again.";
    if (!Number.isSafeInteger(size) || size < 1) throw new PreviewError("No file data to preview.");
    if (size > MAX_BYTES) throw new PreviewError("CSV preview supports files up to 2 MiB. Use Open for the original.");
    const response = await fetch(url, {
      credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal,
    });
    if (response.status === 401) throw new PreviewError("Sign in again to preview this file.");
    if (response.status === 404) throw new PreviewError("This file is no longer available.");
    if (response.status !== 200 || !response.body) throw new PreviewError(mismatch);
    const reader = response.body.getReader();
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > size) {
        await reader.cancel();
        throw new PreviewError(mismatch);
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== size) throw new PreviewError(mismatch);
    return bytes;
  }

  function node(tag, text) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  }

  // All cells, including links, markup and formulas, stay literal text.
  function render(dialog, status, name, data) {
    const view = node("div");
    view.className = "csv-scroll";
    view.tabIndex = 0;
    view.setAttribute("role", "region");
    view.setAttribute("aria-label", "Scrollable CSV preview: " + name);
    const table = node("table");
    const head = node("thead"), titles = node("tr"), body = node("tbody");
    for (const name of data.headers) {
      const cell = node("th", name);
      cell.scope = "col";
      titles.append(cell);
    }
    for (const row of data.rows) {
      const line = node("tr");
      for (const cell of row) line.append(node("td", cell));
      body.append(line);
    }
    head.append(titles);
    table.append(node("caption", name + ". First non-empty row used as headings."), head, body);
    view.append(table);
    dialog.append(view);
    status.textContent = "Rows shown: " + data.rows.length + ". Columns: " + data.headers.length + "." +
      (data.moreRows ? " More rows omitted." : "") +
      (data.moreColumns ? " Extra columns omitted." : "") +
      (data.shorterCells ? " Long cells shortened to 500 characters." : "");
  }

  async function preview(holder, opener, name, url, size) {
    if (!opener.isConnected || !holder.contains(opener)) return;
    const controller = new AbortController();
    const dialog = node("dialog");
    dialog.className = "csv-dialog";
    dialog.setAttribute("aria-label", "CSV preview: " + name);
    const close = node("button", "Close preview");
    close.type = "button";
    close.addEventListener("click", () => dialog.close());
    const status = node("p", "Reading CSV…");
    status.setAttribute("role", "status");
    dialog.append(close, node("h2", name), status);
    holder.append(dialog);
    dialog.addEventListener("close", () => {
      controller.abort();
      dialog.remove();
      if (opener.isConnected) opener.focus();
    }, { once: true });
    dialog.showModal();
    close.focus();
    try {
      const bytes = await readBytes(url, size, controller.signal);
      if (dialog.open && dialog.isConnected) render(dialog, status, name, parseCsv(bytes));
    } catch (err) {
      if (dialog.open && dialog.isConnected) {
        status.textContent = err instanceof PreviewError ? err.message : "Could not preview this CSV. Try again.";
      }
    }
  }

  window.BZLibraryCsv = function (holder, items) {
    const links = holder.querySelectorAll("a.docfolder");
    links.forEach((link, index) => {
      const file = items[index];
      if (!file || typeof file.filename !== "string" || !/\.csv$/i.test(file.filename)) return;
      const id = String(file.id);
      if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) return;
      const url = "/api/buzzy/assets/" + id;
      if (link.getAttribute("href") !== url) return;
      const card = node("div");
      card.className = "csv-card";
      const button = node("button", "Preview CSV");
      button.type = "button";
      button.className = "secondary";
      button.setAttribute("aria-label", "Preview CSV: " + file.filename);
      button.addEventListener("click", () => preview(holder, button, file.filename, url, Number(file.bytes)));
      link.replaceWith(card);
      card.append(link, button);
    });
  };
})();
