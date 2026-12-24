/**
 * What can be told about a key by looking at it, in this page and nowhere else: is it a key at all.
 * Nothing here is sent, kept or logged. What an AI company does with what it gets is the server's to
 * say, in one place (src/lib/buzzy/aiTerms.ts), so no company's terms stand here.
 *
 *   BeeZillaKeyCheck.looksLikeKey(text)      does a message hold a key? Talk asks before it sends one.
 *   BeeZillaKeyCheck.hold(text, row, send)   the same question for the smaller chats: true, and asked in
 *                                            `row`, when the words hold a key (chat.js, whiteboard.js,
 *                                            code-monkey.js)
 *   BeeZillaKeyCheck.hide(what)              the same words with each key left out: for what goes along
 *                                            without being typed as a message, such as the board's notes
 *                                            and a paper. A text, or a list or an object that holds texts
 *
 * Each page that has a chat loads it by itself, before the chat.
 */
(function () {
  "use strict";
  if (window.BeeZillaKeyCheck) return;

  // Keys that say what they are by how they start: AI companies first, then others people paste.
  var STARTS = "(^|[^A-Za-z0-9_-])(?:" + [
    "sk-[A-Za-z0-9_-]{20,}", "AIza[A-Za-z0-9_-]{30,}", "AQ\\.[A-Za-z0-9_-]{20,}", "gsk_[A-Za-z0-9]{20,}", "xai-[A-Za-z0-9]{20,}",
    "pplx-[A-Za-z0-9]{20,}", "hf_[A-Za-z0-9]{20,}", "r8_[A-Za-z0-9]{20,}", "nvapi-[A-Za-z0-9_-]{20,}", "tgp_v1_[A-Za-z0-9_-]{20,}", "fw_[A-Za-z0-9]{20,}",
    "gh[pousr]_[A-Za-z0-9]{30,}", "github_pat_[A-Za-z0-9_]{30,}", "glpat-[A-Za-z0-9_-]{20,}", "(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}",
    "xox[abprs]-[A-Za-z0-9-]{20,}", "xapp-[A-Za-z0-9-]{30,}", "(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])",
    "csk-[a-z0-9]{30,}", "sk_[0-9a-f]{40,}", "pa-[A-Za-z0-9_-]{40,}", "tvly-[A-Za-z0-9-]{24,}", "lsv2_(?:pt|sk)_[0-9a-f_]{30,}", "npm_[A-Za-z0-9]{30,}", "SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{30,}",
    "(?:SK|key-)[0-9a-f]{32}(?![A-Za-z0-9])", "shp(?:at|ca|pa|ss)_[0-9a-f]{32}", "do[opr]_v1_[0-9a-f]{60,}", "ntn_[A-Za-z0-9]{40,}", "lin_api_[A-Za-z0-9]{30,}", "sbp_[0-9a-f]{40}", "GOCSPX-[A-Za-z0-9_-]{24,}",
    "pat[A-Za-z0-9]{14}\\.[0-9a-f]{60,}", "[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}", "[MNO][A-Za-z0-9_-]{22,}\\.[A-Za-z0-9_-]{6}\\.[A-Za-z0-9_-]{27,}", "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9a-f]{32}",
    "eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{20,}", "-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----", "[a-z][a-z0-9+.]{2,20}://[^\\s:/@]{1,64}:[^\\s/@]{8,}@",
  ].join("|") + ")";
  var KNOWN = new RegExp(STARTS), EVERY = new RegExp(STARTS, "g");
  var SAYS_KEY = /\b(?:api|access|secret|auth)[ _-]?(?:key|token)s?\b|\bmy (?:ai |own |new )?key\b|\bkey ?(?:is|:|=)/i;
  var LONG = /^(?:[A-Za-z0-9_-]{28,}|[A-Za-z0-9+/]{40}|(?=[^a-z]*[a-z])(?=[^A-Z]*[A-Z])[A-Za-z0-9]{24,27})$/;
  function scrambled(w) {
    return LONG.test(w) && /[A-Za-z]/.test(w) && (w.match(/[0-9]/g) || []).length >= 4 &&
      !/^0x[0-9a-fA-F]{40}$/.test(w) && !/^(?:[A-Z]?[a-z]{2,}){3,}[0-9]*$/.test(w) &&   // a wallet's address, a name in some code
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(w) && !/[a-z]{12,}/.test(w) &&
      w.split(/[-_/]/).filter(function (s) { return /^[A-Za-z]{3,}$/.test(s); }).length < 3;   // a file's name, or a page's
  }
  /** One that names itself, anywhere; or one long scrambled word that is the whole message or comes with the word key. */
  function looksLikeKey(text) {
    var t = String(text || "").trim();
    if (!t) return false;
    if (KNOWN.test(t)) return true;
    var words = t.split(/[\s"'`<>,;:=()]+/).filter(Boolean);
    return (words.length === 1 || SAYS_KEY.test(t)) && words.some(scrambled);
  }

  var LEFT_OUT = "[a key, left out]";
  var BLOCK = /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )?PRIVATE KEY-----|$)/g;
  /** One that names itself is left out anywhere; a scrambled word only where its line, or the one before it, says key. */
  function hideIn(text) {
    var said = false;
    return text.replace(BLOCK, LEFT_OUT).replace(EVERY, "$1" + LEFT_OUT).split("\n").map(function (line) {
      var here = SAYS_KEY.test(line), near = here || said;
      if (line.trim()) said = here;
      return near ? line.replace(/[^\s"'`<>,;:=()]+/g, function (w) { return scrambled(w) ? LEFT_OUT : w; }) : line;
    }).join("\n");
  }
  function hide(what) {
    if (typeof what === "string") return hideIn(what);
    if (Array.isArray(what)) return what.map(hide);
    if (!what || typeof what !== "object") return what;
    var out = {};
    Object.keys(what).forEach(function (k) { out[k] = hide(what[k]); });
    return out;
  }

  /** Not sent: the words stay in their box, `row` says why, and its button sends these very words. */
  function hold(text, row, send) {
    row.setAttribute("role", "status");
    row.textContent = "";
    row.hidden = !looksLikeKey(text);
    if (row.hidden) return false;
    row.appendChild(document.createTextNode("This looks like a key, so it wasn't sent. An AI key belongs in its own box in Settings, where BeeZilla locks it away. Leave any other key out of the chat. "));
    var yes = document.createElement("button");
    yes.type = "button";
    yes.className = "bz-key-anyway";
    yes.style.cssText = "background:none;border:0;padding:0;font:inherit;color:inherit;text-decoration:underline;cursor:pointer";
    yes.textContent = "Send anyway";
    yes.addEventListener("click", function () { row.hidden = true; row.textContent = ""; send(); });
    row.appendChild(yes);
    return true;
  }

  window.BeeZillaKeyCheck = {
    looksLikeKey: looksLikeKey,
    hold: hold,
    hide: hide,
  };
})();
