/**
 * reply-markdown.js — the bounded display subset for reply text (Bug 4, shape A).
 *
 * QA (16851 item 4) saw the draft pipeline's markdown on the conversation card
 * and the chat bubbles as literal characters: ***, **Draft Reply**,
 * ### Customer Complaint Reply, **Facts**. This paints that subset as DOM
 * nodes — and nothing else:
 *
 *   - a line that is only *** or ---      → <hr>
 *   - a line that starts "### "           → <h3>   (###x, ####x and a bare ### stay text)
 *   - **...** inline                      → <strong>
 *   - [label](/api/buzzy/documents/...)   → <a class="doc-chip"> — the chip rule
 *     documentLinkChips applied in talk.html before this file existed (W3, brief
 *     15988), moved here verbatim: same regex, same same-origin href surface,
 *     same doc-chip class, same .ics download attribute. A string renderer
 *     cannot feed a node body, so the rule lives with the body now.
 *   - everything else                     → text
 *
 * The property this file keeps: createElement + textContent only, never
 * innerHTML — a <script> in a reply stays text. No links, images or tags come
 * from reply text beyond the chip rule above; markers do not nest
 * (**[x](y)** is one strong holding literal text).
 *
 * Line breaks are "\n" text nodes, never <br> — hosts lay the body out with
 * white-space:pre-wrap (.bubble-text in talk.html, .bzc-b in chat.js).
 * renderInto APPENDS; callers hand it a node they own and clear it if they
 * repaint (chat.js's paintReplyText does).
 *
 * Pins: scripts/test-reply-markdown.ts (node shapes + HTML-passthrough rejection)
 * and the W3 chip pins in scripts/test-reply-guards.ts.
 */
(function () {
  "use strict";

  // A line that is only *** or --- — surrounding spaces do not make it anything else.
  var HR_LINE = /^[ \t]*(?:\*\*\*|---)[ \t]*$/;
  // A ### line becomes h3: ### needs a space and something after it, so "###x",
  // "#### Facts" and a bare "### " stay text. The subset is exactly ###, no deeper.
  var H3_LINE = /^[ \t]*###[ \t]+(\S.*)$/;

  function appendInline(parent, line) {
    var src = String(line);
    // Chip first, bold second, leftmost match wins. The chip alternative is the
    // documentLinkChips regex — same character sets, literal ( and ) around the
    // href; bold is non-greedy on a single line.
    // Besides documents: something BeeZilla got on the Hive (boardRecipes.ts opensAt). Those two places and no
    // other, so a stranger's words in a reply can't lead anywhere else.
    var re = /\[([^[\]\n]{1,90})\]\((\/api\/buzzy\/documents\/[^)\s]+|\/buzzy\/(?:talk\?recipe=|hive#skill-)[\w-]{1,80})\)|\*\*(.+?)\*\*/g;
    var last = 0;
    var m;
    while ((m = re.exec(src)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(src.slice(last, m.index)));
      if (m[3] !== undefined) {
        var strong = document.createElement("strong");
        strong.textContent = m[3];
        parent.appendChild(strong);
      } else {
        // The chip: label and href go in as text and attribute — never as markup.
        var a = document.createElement("a");
        a.className = "doc-chip";
        a.href = m[2];
        a.textContent = m[1];
        if (/[?&]format=ics\b/.test(m[2])) a.setAttribute("download", "");
        parent.appendChild(a);
      }
      last = m.index + m[0].length;
    }
    if (last < src.length) parent.appendChild(document.createTextNode(src.slice(last)));
  }

  function renderInto(parent, text) {
    var lines = String(text == null ? "" : text).replace(/\r\n/g, "\n").split("\n");
    var prevPlain = false;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (HR_LINE.test(line)) {
        parent.appendChild(document.createElement("hr"));
        prevPlain = false;
        continue;
      }
      var h3 = H3_LINE.exec(line);
      if (h3) {
        var h = document.createElement("h3");
        appendInline(h, h3[1]);
        parent.appendChild(h);
        prevPlain = false;
        continue;
      }
      // Two plain lines are separated by the "\n" character — the host is
      // pre-wrap. A block (hr, h3) breaks the line by itself, so no separator
      // sits next to one.
      if (prevPlain) parent.appendChild(document.createTextNode("\n"));
      appendInline(parent, line);
      prevPlain = true;
    }
  }

  function renderFragment(text) {
    var frag = document.createDocumentFragment();
    renderInto(frag, text);
    return frag;
  }

  window.BeeZillaReplyMarkdown = {
    version: "1",
    renderInto: renderInto,
    renderFragment: renderFragment,
  };
})();