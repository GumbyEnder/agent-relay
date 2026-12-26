/* Company tabs shared by Jobs, Chat, Library, and Memory.
   The active company is kept in localStorage so a switch moves the whole workspace.
   Adding one goes in steps, like an installer: its name first, then whether it has a website (owner,
   24 December 2026: "a lot of companies are not going to have a website. I would start with a name").
   Adding from a website shows a card. A line is a company fact only after Confirm or Change.
   A company is also who you share with (owner, 25 December 2026: "there is a company in which you can share
   what you know with a company or a group of people"): People says who is in it and adds them, and Share board
   (board-share.js) shares a board with it. The rules are the server's (src/lib/buzzy/companyPeople.ts). */
(function () {
  var KEY = "bz_active_company";
  var state = { companies: [], activeId: null, ready: false, started: false, signedOut: false };
  var listeners = [];
  var mounts = [];
  var adding = false;
  var addStep = "name";   // name → site (do you have a website?) → url (yes: which one)
  var busy = false;
  var err = "";
  var draftUrl = "";
  var draftName = "";
  var editingId = "";
  var editDraft = "";
  var cardMode = "hidden"; // hidden | view | edit | people
  var people = null;       // the one company whose People is open: { id, list, boards, err, made, asking, draft, busy }
  var joined = [];         // other people's companies I am in: { id, name, owner }
  var leaving = "";        // the one of those whose Leave was pressed, until the yes
  var showing = "";        // in People: another company than the one you work for. Looking who is in it switches nothing

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function injectStyle() {
    if (document.getElementById("bz-co-style")) return;
    var style = document.createElement("style");
    style.id = "bz-co-style";
    style.textContent =
      "#companyTabs{background:#141414;border-bottom:1px solid #222}" +
      ".bz-co-bar{max-width:1120px;margin:0 auto;padding:0.55rem 1.5rem 0.7rem;display:flex;flex-wrap:wrap;gap:0.45rem;align-items:center}" +
      ".bz-co-empty{color:#9a9a9a;font-size:0.85rem;margin-right:0.25rem}" +
      ".bz-co-tab{font:inherit;font-size:0.85rem;padding:0.38rem 0.8rem;border-radius:999px;border:1px solid #3a3a3a;background:transparent;color:#C9CDD2;cursor:pointer;font-weight:600}" +
      ".bz-co-tab.is-on{background:var(--bz-accent);color:var(--bz-accent-ink);border-color:var(--bz-accent);font-weight:800;box-shadow:0 0 0 2px var(--bz-accent)}" +
      ".bz-co-add{font:inherit;font-size:0.85rem;padding:0.38rem 0.8rem;border-radius:999px;border:1px dashed var(--bz-accent);background:transparent;color:var(--bzag-text, var(--bz-accent));cursor:pointer;font-weight:700}" +
      ".bz-co-form,.bz-co-wait{max-width:1120px;margin:0 auto;padding:0 1.5rem 0.75rem;display:flex;flex-wrap:wrap;gap:0.45rem;align-items:center}" +
      ".bz-co-form label,.bz-co-step,.bz-co-hint,.bz-co-q{flex:1 1 100%}" +
      ".bz-co-form label{display:flex;flex-direction:column;gap:0.3rem}" +
      ".bz-co-step{color:#9a9a9a;font-size:0.72rem;font-weight:700;letter-spacing:0.06em;text-transform:uppercase}" +
      ".bz-co-hint{color:#a9a9a9;font-size:0.82rem;line-height:1.4;max-width:32rem}" +
      ".bz-co-q{color:#f2f2f2;font-size:1rem;font-weight:700}" +
      ".bz-co-form input{font:inherit;padding:0.45rem 0.6rem;border-radius:6px;border:1px solid #333;background:#0A0A0A;color:#fff;min-width:16rem}" +
      ".bz-co-form button,.bz-co-line button,.bz-co-edit button{font:inherit;font-size:0.85rem;padding:0.42rem 0.75rem;border-radius:6px;border:1px solid var(--bz-accent);background:var(--bz-accent);color:var(--bz-accent-ink);font-weight:800;cursor:pointer}" +
      ".bz-co-form button.bz-co-cancel,.bz-co-form button.bz-co-byname,.bz-co-line button.bz-co-quiet,.bz-co-edit button.bz-co-quiet{background:transparent;color:var(--bzag-text, var(--bz-accent))}" +
      ".bz-co-line button+button{margin-left:0.5rem}" +
      ".bz-co-line button.bz-co-drop{background:transparent;color:#e7b1b1;border-color:#5a3030}" +
      ".bz-co-err{color:#C45B5B;font-size:0.8rem}" +
      ".bz-co-wait{color:#C9CDD2;font-size:0.9rem}" +
      ".bz-co-card{max-width:1120px;margin:0 auto;padding:0 1.5rem 1rem}" +
      ".bz-co-card-inner{background:#0A0A0A;border:1px solid #2A2A2A;border-radius:10px;padding:0.9rem 1rem 0.4rem}" +
      ".bz-co-card h2{font-size:1.05rem;margin:0 0 0.35rem;color:#fff}" +
      ".bz-co-card .bz-co-lead{margin:0 0 0.35rem;color:#C9CDD2;font-size:0.9rem}" +
      ".bz-co-line{border-top:1px solid #222;padding:0.7rem 0}" +
      ".bz-co-k{color:#9a9a9a;font-size:0.72rem;font-weight:700;letter-spacing:0.03em;text-transform:uppercase}" +
      ".bz-co-val{display:block;color:#fff;font-size:0.98rem;margin:0.15rem 0}" +
      ".bz-co-src{color:#9a9a9a;font-size:0.78rem;margin:0.15rem 0 0.45rem}" +
      ".bz-co-src a{color:var(--bzag-text, var(--bz-accent))}" +
      ".bz-co-confirmed{color:#8FCB9B;font-size:0.78rem;font-weight:700}" +
      ".bz-co-edit input{font:inherit;padding:0.4rem 0.55rem;border-radius:6px;border:1px solid #333;background:#141414;color:#fff;width:min(36rem,100%);display:block;margin:0.35rem 0}" +
      ".bz-co-tools{margin-left:auto;display:inline-flex;flex-wrap:wrap;gap:0.4rem;align-items:center}" +
      ".bz-co-people-btn,.bz-co-view,.bz-co-edit-btn{font:inherit;font-size:0.8rem;padding:0.32rem 0.6rem;border-radius:6px;border:1px solid #3a3a3a;background:transparent;color:#C9CDD2;cursor:pointer;font-weight:600}" +
      ".bz-co-people-btn.is-on,.bz-co-view.is-on,.bz-co-edit-btn.is-on{background:#2A2A2A;color:var(--bzag-text, var(--bz-accent));border-color:var(--bz-accent)}" +
      // People: big enough to read, one person a line, their buttons at the end (below them where it is narrow).
      ".bz-co-people{font-size:1rem;line-height:1.45;padding-bottom:0.9rem}" +
      ".bz-co-card .bz-co-people .bz-co-lead{font-size:1rem;margin-bottom:0.7rem}" +
      ".bz-co-people h3{font-size:1rem;margin:1rem 0 0.2rem;color:#fff}" +
      ".bz-co-people p{margin:0.3rem 0;color:#C9CDD2}" +
      ".bz-co-person-form,.bz-co-linkrow{--btn-h:44px;display:flex;flex-wrap:wrap;gap:0.5rem;align-items:flex-end}" +
      ".bz-co-person-form label{flex:1 1 14rem;display:flex;flex-direction:column;gap:0.3rem;color:#fff;font-weight:600}" +
      ".bz-co-people input{font:inherit;font-weight:400;box-sizing:border-box;width:100%;min-height:44px;padding:0.45rem 0.8rem;border:1px solid #333;background:#0A0A0A;color:#fff}" +
      ".bz-co-linkrow input{flex:1 1 12rem;width:auto;min-width:0}" +
      ".bz-co-invite{margin:0.8rem 0 0.2rem;padding:0.7rem 0 0.1rem;border-top:1px solid #333}" +
      ".bz-co-invite b,.bz-co-persons b{color:#fff;overflow-wrap:anywhere}" +
      ".bz-co-persons{list-style:none;margin:0.8rem 0 0;padding:0}" +
      ".bz-co-persons li{display:flex;flex-wrap:wrap;gap:0.4rem 0.5rem;align-items:center;padding:0.6rem 0;border-top:1px solid #2A2A2A}" +
      ".bz-co-persons .bz-co-who{flex:1 1 16rem;min-width:0;display:flex;flex-direction:column;color:#C9CDD2;overflow-wrap:anywhere}" +
      ".bz-co-acts{display:flex;flex-wrap:wrap;gap:0.5rem;margin-left:auto}" +   // its buttons stay together
      ".bz-co-boards{margin:0;padding-left:1.2rem;color:#C9CDD2}" +
      ".bz-co-people .bz-co-err{font-size:1rem;color:#ff9a9a}" +
      ".bz-co-details{margin:0.4rem 0 0.8rem}" +
      ".bz-co-details input{font:inherit;padding:0.4rem 0.55rem;border-radius:6px;border:1px solid #333;background:#141414;color:#fff;width:min(36rem,100%);display:block;margin:0.2rem 0 0.5rem}" +
      ".bz-co-save-details{font:inherit;font-size:0.85rem;padding:0.42rem 0.75rem;border-radius:6px;border:1px solid var(--bz-accent);background:var(--bz-accent);color:var(--bz-accent-ink);font-weight:800;cursor:pointer}" +
      // The window the company control at the bottom left opens (openAdd below).
      "#bzCoWindow{position:fixed;left:calc(var(--bzag-w,72px) + 12px);bottom:12px;z-index:900;box-sizing:border-box;width:min(560px,calc(100vw - var(--bzag-w,72px) - 24px));max-height:calc(100vh - 24px);display:flex;flex-direction:column;background:#101010;border:1px solid #2c2c2c;box-shadow:0 24px 60px rgba(0,0,0,.55);color:#e8e8e8;font:15px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
      "#bzCoWindow[hidden]{display:none}" +
      "#bzCoWindow .bz-co-win-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px 4px 18px;font-size:1.1rem;font-weight:700}" +
      "#bzCoWindow .bz-co-win-x{flex:0 0 auto;width:36px;height:36px;padding:0;border:1px solid #3a3a3a;background:#101010;color:#e8e8e8;font:inherit;cursor:pointer}" +
      "#bzCoWindow .bz-co-win-x:hover{border-color:var(--bz-accent)}" +
      "#bzCoWindow .bz-co-win-body{overflow:auto;overscroll-behavior:contain;padding-bottom:8px}" +
      "#bzCoWindow .bz-co-bar,#bzCoWindow .bz-co-form,#bzCoWindow .bz-co-wait,#bzCoWindow .bz-co-card{padding-inline:18px}" +
      "#bzCoWindow .bz-co-form label{flex:1 1 100%;display:flex;flex-direction:column;gap:6px;font-weight:600}" +
      "#bzCoWindow .bz-co-form input{min-width:0;width:100%;box-sizing:border-box;min-height:44px}" +
      "#bzCoWindow button:not(.bz-co-win-x){min-height:40px}" +
      "#bzCoWindow .bz-co-err{flex:1 1 100%;color:#ff9a9a;font-size:1rem}" +
      "@media (max-width:640px){#bzCoWindow{left:12px;right:12px;width:auto}}";
    document.head.appendChild(style);
  }

  function byId(id) {
    for (var i = 0; i < state.companies.length; i++) {
      if (state.companies[i].id === id) return state.companies[i];
    }
    return null;
  }
  function active() { return byId(state.activeId); }

  function emit() {
    var current = active();
    listeners.slice().forEach(function (fn) {
      try { fn(current); } catch (e) { /* a page refresh must not break the tabs */ }
    });
  }

  function replaceCompany(company) {
    if (!company || !company.id) return;
    var found = false;
    state.companies = state.companies.map(function (c) {
      if (c.id !== company.id) return c;
      found = true;
      return company;
    });
    if (!found) state.companies.push(company);
  }

  function pageHref(page) {
    return /^https?:\/\//i.test(page || "") ? page : "";
  }

  function sourceHtml(line) {
    var page = pageHref(line.page);
    var link = page ? '<a href="' + esc(page) + '" target="_blank" rel="noopener">' + esc(page) + "</a>" : esc(line.page || "");
    var lead = line.edited ? "You changed this. Started from the website" : "from the website";
    return lead + (link ? " · " + link : "");
  }

  function cardHtml(company, readOnly) {
    var lines = (company && company.lines) || [];
    var html = '<section class="bz-co-card"><div class="bz-co-card-inner">';
    if (readOnly) {
      html += "<h2>About " + esc(company.name) + "</h2>";
      if (company.oneLiner) html += '<p class="bz-co-lead">' + esc(company.oneLiner) + "</p>";
    } else {
      html += '<div class="bz-co-details">' +
        '<label class="bz-co-k">Company name</label>' +
        '<input data-name value="' + esc(company.name) + '" maxlength="80">' +
        '<label class="bz-co-k">What they do — one line</label>' +
        '<input data-oneliner value="' + esc(company.oneLiner || "") + '" maxlength="280">' +
        '<button type="button" class="bz-co-save-details" data-act="save-details">Save details</button>' +
        "</div>";
    }
    lines.forEach(function (line) {
      var confirmed = line.status === "confirmed";
      html += '<div class="bz-co-line" data-line="' + esc(line.id) + '">';
      html += '<div class="bz-co-k">' + esc(line.label || line.key) + "</div>";
      if (!readOnly && editingId === line.id) {
        html += '<div class="bz-co-edit">' +
          '<input data-edit value="' + esc(editDraft) + '" maxlength="280">' +
          '<button type="button" class="primary" data-act="save">Save</button>' +
          '<button type="button" class="bz-co-quiet" data-act="cancel-edit">Cancel</button>' +
          "</div>";
      } else {
        html += '<b class="bz-co-val">' + esc(line.value) + "</b>";
        html += '<div class="bz-co-src">' +
          (confirmed ? '<span class="bz-co-confirmed">Confirmed</span> · ' : "") +
          sourceHtml(line) + "</div>";
        if (!readOnly) {
          if (!confirmed) html += '<button type="button" class="primary" data-act="confirm">Confirm</button>';
          html += '<button type="button" class="bz-co-quiet" data-act="change">Change</button>';
          html += '<button type="button" class="bz-co-drop" data-act="drop">Drop</button>';
        }
      }
      html += "</div>";
    });
    if (err) html += '<p class="bz-co-err">' + esc(err) + "</p>";
    html += "</div></section>";
    return html;
  }

  // ── the people in it ──────────────────────────────────────────────────
  var PEOPLE_URL = "/api/buzzy/company-people";
  function call(method, path, body) {
    var init = { method: method, credentials: "same-origin", headers: { Accept: "application/json" } };
    if (body) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(body); }
    return fetch(PEOPLE_URL + path, init).then(readJson).catch(function () { return { ok: false, status: 0, data: {} }; });
  }
  function why(res) {
    if (res.status === 401) return "Sign in first.";
    return (res.data && typeof res.data.error === "string" && res.data.error) || "BeeZilla could not be reached. Try again.";
  }
  function day(v) {
    var d = v ? new Date(v) : null;
    if (!d || isNaN(d.getTime())) return "";
    try { return d.toLocaleDateString(undefined, { day: "numeric", month: "long" }); } catch (e) { return ""; }
  }
  function whole(path) { return location.origin + path; }

  function loadPeople(id) {
    if (!people || people.id !== id) people = { id: id, list: null, boards: [], err: "", made: null, asking: "", draft: "", busy: false };
    var p = people;
    return call("GET", "/" + encodeURIComponent(id)).then(function (res) {
      if (people !== p) return;
      if (res.ok) { p.list = res.data.people || []; p.boards = res.data.boards || []; }
      else p.err = why(res);
      renderAll();
    });
  }
  function loadJoined() {
    return call("GET", "").then(function (res) {
      joined = (res.ok && res.data && res.data.companies) || [];
      if (joined.length) { renderAll(); emit(); }
    });
  }

  function personHtml(company, one) {
    var asking = people.asking === one.id, who = one.name || one.email;
    var html = '<li data-person="' + esc(one.id) + '"><span class="bz-co-who"><b>' + esc(who) + "</b><span>";
    if (asking) html += "They stop seeing what you share with " + esc(company.name) + ".";
    else {
      html += (one.name ? esc(one.email) + " · " : "") +
        (one.joined ? "Joined " + esc(day(one.since)) : one.link ? "Not joined yet" : "Not joined. The link has run out.");
    }
    html += "</span></span>";
    html += '<span class="bz-co-acts">';
    if (asking) {
      return html + '<button type="button" class="primary" data-person-act="out">Yes, remove</button>' +
        '<button type="button" data-person-act="keep">Cancel</button></span></li>';
    }
    if (!one.joined) html += one.link ? '<button type="button" data-person-act="copy">Copy link</button>' : '<button type="button" data-bz-icon="link" data-person-act="again">New link</button>';
    return html + '<button type="button" data-bz-icon="bin" data-person-act="remove" aria-label="Remove ' + esc(who) + '">Remove</button></span></li>';
  }
  function peopleHtml(company) {
    var p = people && people.id === company.id ? people : { list: null, boards: [], draft: "" };
    var name = esc(company.name), off = p.busy ? " disabled" : "";
    var html = '<section class="bz-co-card"><div class="bz-co-card-inner bz-co-people">' +
      "<h2>People in " + name + "</h2>" +
      '<p class="bz-co-lead">They see the boards you share with ' + name + ", and nothing else of yours. They can share theirs with it too.</p>" +
      '<form class="bz-co-person-form"><label>Add someone by email<input name="email" type="email" autocomplete="off" maxlength="200" placeholder="name@example.com" value="' + esc(p.draft) + '"' + off + "></label>" +
      '<button type="submit" class="primary"' + off + ">Add</button></form>";
    if (p.err) html += '<p class="bz-co-err" role="alert">' + esc(p.err) + "</p>";
    if (p.made) {
      html += '<div class="bz-co-invite" role="status"><p>Send this link to <b>' + esc(p.made.email) + "</b>. BeeZilla sent no email. It works for " + esc(p.made.days) + " days.</p>" +
        '<div class="bz-co-linkrow"><input readonly aria-label="The link to join" value="' + esc(p.made.link) + '"><button type="button" class="primary" data-person-act="copy-made">' + (p.made.copied ? "Copied" : "Copy link") + "</button></div></div>";
    }
    if (!p.list) html += p.err ? "" : "<p>Looking who is in it…</p>";
    else if (!p.list.length) html += "<p>Nobody is in it yet.</p>";
    else html += '<ul class="bz-co-persons">' + p.list.map(function (one) { return personHtml(company, one); }).join("") + "</ul>";
    if (p.boards.length) {
      html += "<h3>Shared with them</h3><ul class=\"bz-co-boards\">" + p.boards.map(function (b) { return "<li>" + esc(b.title) + "</li>"; }).join("") + "</ul>";
    } else if (p.list && p.list.length) html += "<p>No board is shared with them yet. Open a board and press Share board.</p>";
    return html + "</div></section>";
  }
  // Other people's companies I was added to: whose, what they share, and the way out.
  function joinedHtml() {
    if (!joined.length || adding || cardMode !== "hidden") return "";
    return '<section class="bz-co-card"><div class="bz-co-card-inner bz-co-people"><h2>You were added to</h2><ul class="bz-co-persons">' + joined.map(function (c) {
      var asks = leaving === c.id;
      return '<li data-joined="' + esc(c.id) + '"><span class="bz-co-who"><b>' + esc(c.name) + "</b><span>" +
        (asks ? "You stop seeing what is shared with it." : esc(c.owner)) + '</span></span><span class="bz-co-acts">' +
        (asks ? '<button type="button" class="primary" data-bz-icon="signout" data-joined-act="out">Yes, leave</button><button type="button" data-joined-act="stay">Cancel</button>'
          : '<button type="button" data-joined-act="see">See what they share</button><button type="button" data-bz-icon="signout" data-joined-act="leave" aria-label="Leave ' + esc(c.name) + '">Leave</button>') + "</span></li>";
    }).join("") + "</ul></div></section>";
  }

  function copy(text) {
    var field = document.createElement("textarea");
    function old() {
      field.value = text;
      field.style.position = "fixed";
      field.style.opacity = "0";
      document.body.appendChild(field);
      field.select();
      var done = false;
      try { done = document.execCommand("copy"); } catch (e) { done = false; }
      document.body.removeChild(field);
      return done;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(function () { return true; }, old);
    return Promise.resolve(old());
  }
  function addPerson(company, email) {
    var p = people;
    if (!p || p.busy) return;
    p.draft = email;
    p.err = "";
    p.made = null;
    if (!email) { p.err = "Type their email address."; renderAll(); return; }
    p.busy = true;
    renderAll();
    call("POST", "/" + encodeURIComponent(company.id), { email: email }).then(function (res) {
      if (people !== p) return;
      p.busy = false;
      if (!res.ok) { p.err = why(res); renderAll(); return; }
      p.draft = "";
      p.made = { email: res.data.person.email, link: whole(res.data.person.link), days: res.data.days };
      loadPeople(company.id);
    });
  }
  function personAct(company, id, act) {
    var p = people, one = p && (p.list || []).filter(function (x) { return x.id === id; })[0];
    if (!p || p.busy) return;
    p.err = "";
    if (act === "copy-made" || act === "copy") {
      var made = act === "copy" && one ? { email: one.email, link: whole(one.link), days: 7 } : p.made;
      if (!made) return;
      copy(made.link).then(function (done) {
        if (people !== p) return;
        made.copied = done;
        p.made = made;
        if (!done) p.err = "That could not be copied. Select the link and copy it yourself.";
        renderAll();
      });
      return;
    }
    if (!one) return;
    if (act === "again") { addPerson(company, one.email); return; }
    if (act === "remove" || act === "keep") { p.asking = act === "remove" ? id : ""; renderAll(); return; }
    if (act !== "out") return;
    p.busy = true;
    call("DELETE", "/" + encodeURIComponent(company.id) + "/" + encodeURIComponent(id)).then(function (res) {
      if (people !== p) return;
      p.busy = false;
      p.asking = "";
      if (!res.ok) p.err = "They may still be in it. " + why(res);
      else if (p.made && p.made.email === one.email) p.made = null;
      loadPeople(company.id);
    });
  }
  function joinedAct(id, act) {
    if (act === "see") {
      closeWindow();
      var tab = document.querySelector('#bzPlaces [data-tab="inspiration"]') || document.querySelector('[data-tab="inspiration"]');
      if (tab) tab.click(); else location.href = "/buzzy/talk";
      return;
    }
    if (act !== "out") { leaving = act === "leave" ? id : ""; err = ""; renderAll(); return; }
    call("DELETE", "/" + encodeURIComponent(id)).then(function (res) {
      leaving = "";
      if (res.ok || res.status === 404) joined = joined.filter(function (c) { return c.id !== id; });
      else err = why(res);
      renderAll();
      emit();
    });
  }
  function wirePeople(el, current) {
    var form = el.querySelector(".bz-co-person-form");
    if (form) {
      var field = form.querySelector("input");
      if (people && people.focus && !people.busy) { people.focus = false; field.focus({ preventScroll: true }); }
      field.addEventListener("input", function () { if (people) people.draft = field.value; });
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (people) people.focus = true;
        addPerson(current, field.value.trim());
      });
    }
    el.querySelectorAll("[data-person-act]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var li = btn.closest("[data-person]");
        personAct(current, li ? li.getAttribute("data-person") : "", btn.getAttribute("data-person-act"));
      });
    });
    el.querySelectorAll("[data-joined-act]").forEach(function (btn) {
      btn.addEventListener("click", function () { joinedAct(btn.closest("[data-joined]").getAttribute("data-joined"), btn.getAttribute("data-joined-act")); });
    });
  }

  function renderInto(el) {
    var current = byId(showing) || active();
    // While one is being added only that step shows, as in an installer.
    var html = adding ? "" : '<div class="bz-co-bar" role="group" aria-label="Companies">';
    if (!state.companies.length && !adding) html += '<span class="bz-co-empty">No company yet</span>';
    if (!adding) state.companies.forEach(function (c) {
      var on = !!current && c.id === current.id;
      html += '<button type="button" data-bz-icon="company" class="bz-co-tab' + (on ? " is-on" : "") + '" aria-pressed="' +
        (on ? "true" : "false") + '" data-co="' + esc(c.id) + '"' +
        (c.id === state.activeId ? ' title="Current company"' : "") + ">" + esc(c.name) + "</button>";
    });
    if (!adding) html += '<button type="button" class="bz-co-add">Add company</button>';
    if (current && !adding) {
      html += '<span class="bz-co-tools">' +
        '<button type="button" class="bz-co-people-btn' + (cardMode === "people" ? " is-on" : "") + '" data-tool="people">People</button>' +
        '<button type="button" class="bz-co-view' + (cardMode === "view" ? " is-on" : "") + '" data-tool="view">View</button>' +
        '<button type="button" class="bz-co-edit-btn' + (cardMode === "edit" ? " is-on" : "") + '" data-tool="edit">Edit</button>' +
        "</span>";
    }
    if (!adding) html += "</div>";
    var said = err ? '<span class="bz-co-err">' + esc(err) + "</span>" : "";
    if (adding && busy) {
      html += '<p class="bz-co-wait">' +
        (addStep === "url" ? "Reading the public website…" : "Adding this company…") +
        "</p>";
    } else if (adding && addStep === "name") {
      html += '<form class="bz-co-form">' +
        '<span class="bz-co-step">Step 1 of 2</span>' +
        '<label>Name of your company <input name="name" maxlength="80" required autocomplete="organization" value="' + esc(draftName) + '"></label>' +
        '<span class="bz-co-hint">This does not need to be an official registered company, but any group, association or business that you’d like to share content with.</span>' +
        '<button type="submit" class="primary">Next</button>' +
        '<button type="button" class="bz-co-cancel">Cancel</button>' +
        said + "</form>";
    } else if (adding && addStep === "site") {
      html += '<form class="bz-co-form">' +
        '<span class="bz-co-step">Step 2 of 2</span>' +
        '<span class="bz-co-q">Does ' + esc(draftName) + " have a website?</span>" +
        '<button type="button" data-site="yes">Yes</button>' +
        '<button type="button" data-site="no">No</button>' +
        '<button type="button" data-site="back">Back</button>' +
        '<button type="button" class="bz-co-cancel">Cancel</button>' +
        said + "</form>";
    } else if (adding) {
      html += '<form class="bz-co-form">' +
        '<span class="bz-co-step">Step 2 of 2</span>' +
        '<label>Website <input name="url" maxlength="300" required placeholder="yourbusiness.com" value="' + esc(draftUrl) + '"></label>' +
        '<button type="submit" class="primary">Read the website</button>' +
        '<button type="button" data-site="ask">Back</button>' +
        '<button type="button" class="bz-co-cancel">Cancel</button>' +
        said + "</form>";
    }
    if (!adding && cardMode === "hidden" && err) html += '<p class="bz-co-card bz-co-err" role="alert">' + esc(err) + "</p>";
    if (current && !adding && cardMode === "people") html += peopleHtml(current);
    else if (current && !adding && cardMode !== "hidden") html += cardHtml(current, cardMode === "view");
    html += joinedHtml();
    el.innerHTML = html;
    wirePeople(el, current);
    el.querySelectorAll(".bz-co-tab").forEach(function (btn) {
      btn.addEventListener("click", function () {
        editingId = "";
        err = "";
        var id = btn.getAttribute("data-co");
        if (cardMode === "people") { showing = id; people = null; loadPeople(id); renderAll(); return; }
        showing = "";
        if (id === state.activeId) { renderAll(); return; }
        select(id);
      });
    });
    el.querySelectorAll("[data-tool]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var t = btn.getAttribute("data-tool");
        cardMode = cardMode === t ? "hidden" : t;
        err = "";
        editingId = "";
        if (cardMode === "people") { people = null; loadPeople(current.id); }
        renderAll();
      });
    });
    var add = el.querySelector(".bz-co-add");
    if (add) add.addEventListener("click", function () {
      adding = true;
      addStep = "name";
      draftName = draftUrl = "";
      err = "";
      editingId = "";
      cardMode = "hidden";
      renderAll();
    });
    var form = el.querySelector(".bz-co-form");
    if (form) {
      var input = form.querySelector("input");
      if (input) input.focus();
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (busy) return;
        if (addStep === "name") {
          draftName = input ? input.value.trim() : "";
          if (!draftName) { err = "Type the company name."; renderAll(); return; }
          err = "";
          addStep = "site";
          renderAll();
          return;
        }
        if (addStep !== "url") return;
        draftUrl = input ? input.value.trim() : "";
        if (!draftUrl) { err = "Paste the website, like yourbusiness.com."; renderAll(); return; }
        createFromWebsite(draftUrl);
      });
      form.querySelector(".bz-co-cancel").addEventListener("click", function () {
        adding = false;
        err = "";
        renderAll();
      });
      form.querySelectorAll("[data-site]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          if (busy) return;
          var to = btn.getAttribute("data-site");
          err = "";
          if (to === "no") { create(draftName); return; }
          addStep = to === "yes" ? "url" : to === "ask" ? "site" : "name";
          renderAll();
        });
      });
    }
    el.querySelectorAll(".bz-co-line").forEach(function (block) {
      var lineId = block.getAttribute("data-line");
      block.querySelectorAll("[data-act]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var act = btn.getAttribute("data-act");
          if (act === "cancel-edit") { editingId = ""; err = ""; renderAll(); return; }
          if (act === "change") {
            var line = ((current && current.lines) || []).filter(function (l) { return l.id === lineId; })[0];
            editingId = lineId;
            editDraft = line ? line.value : "";
            err = "";
            renderAll();
            return;
          }
          if (act === "save") {
            var field = block.querySelector("[data-edit]");
            editDraft = field ? field.value.trim() : "";
            if (!editDraft) { err = "Type what this line should say."; renderAll(); return; }
            actLine(current.id, lineId, "edit", editDraft);
            return;
          }
          if (act === "confirm") actLine(current.id, lineId, "confirm");
          if (act === "drop") actLine(current.id, lineId, "drop");
        });
      });
    });
    var saveDetails = el.querySelector("[data-act='save-details']");
    if (saveDetails) saveDetails.addEventListener("click", function () {
      var nameEl = el.querySelector("[data-name]");
      var oneEl = el.querySelector("[data-oneliner]");
      var name = nameEl ? nameEl.value.trim() : "";
      if (!name) { err = "Type the company name."; renderAll(); return; }
      saveCompanyDetails(current.id, name, oneEl ? oneEl.value.trim() : "");
    });
  }

  function renderAll() {
    injectStyle();
    mounts.forEach(renderInto);
  }

  function select(id) {
    if (!id || state.activeId === id) return;
    var known = state.companies.some(function (c) { return c.id === id; });
    if (!known) return;
    state.activeId = id;
    showing = "";
    if (cardMode === "people") { people = null; loadPeople(id); } else cardMode = "hidden";
    try { localStorage.setItem(KEY, id); } catch (e) { /* private mode */ }
    renderAll();
    emit();
  }

  function rememberActive() {
    var saved = null;
    try { saved = localStorage.getItem(KEY); } catch (e) { /* private mode */ }
    var known = state.companies.some(function (c) { return c.id === saved; });
    state.activeId = known ? saved : (state.companies[0] ? state.companies[0].id : null);
    if (state.activeId) {
      try { localStorage.setItem(KEY, state.activeId); } catch (e) { /* private mode */ }
    }
  }

  function load() {
    return fetch("/api/buzzy/companies", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) {
        state.signedOut = r.status === 401;
        return r.ok ? r.json() : { companies: [] };
      })
      .then(function (d) {
        state.companies = (d && d.companies) || [];
        rememberActive();
        state.ready = true;
        renderAll();
        emit();
        if (!state.signedOut) loadJoined();
      })
      .catch(function () {
        state.ready = true;
        renderAll();
        emit();
      });
  }

  // The add form in a small window of its own, above the company at the bottom left (nav.js). Until
  // 2026-12-23 "＋ Add a company…" went to Talk, where no form was ever shown. Only the X and Esc
  // close it, like every BeeZilla window.
  var win = null;
  var opener = null;
  function closeWindow() {
    if (!win || win.hidden) return;
    win.hidden = true;
    adding = false;
    err = "";
    editingId = "";
    if (opener && opener.isConnected) opener.focus({ preventScroll: true });
  }
  function openWindow(from) {
    opener = from || document.activeElement;
    if (!win) {
      win = document.createElement("div");
      win.id = "bzCoWindow";
      win.setAttribute("role", "dialog");
      win.setAttribute("aria-label", "Your companies");
      win.setAttribute("data-bz-resize", "n e ne");
      win.setAttribute("data-bz-resize-anchor", "start end");
      win.setAttribute("data-bz-resize-key", "companies");
      win.setAttribute("data-bz-resize-min", "320 220");
      win.setAttribute("data-bz-resize-name", "Your companies");
      win.innerHTML = '<div class="bz-co-win-head"><span>Your companies</span>' +
        '<button type="button" class="bz-co-win-x bz-hex-icon" aria-label="Close">&times;</button></div>' +
        '<div class="bz-co-win-body"></div>';
      document.body.appendChild(win);
      win.querySelector(".bz-co-win-x").addEventListener("click", closeWindow);
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && !win.hidden && !e.defaultPrevented) { e.preventDefault(); closeWindow(); }
      });
      mounts.push(win.querySelector(".bz-co-win-body"));
    }
    win.hidden = false;
    adding = false;
    err = "";
    leaving = "";
    showing = "";
    editingId = "";
    cardMode = "hidden";
  }
  function openAdd(from) {
    openWindow(from);
    adding = true;
    addStep = "name";
    draftName = draftUrl = "";
    renderAll();
  }
  /** Who is in a company: the one given, else the one you are working for. With none yet, adding one comes first. */
  function openPeople(from, id) {
    if (id && !byId(id)) {   // added in another tab: never open another company in its place
      load().then(function () {
        if (byId(id)) { openPeople(from, id); return; }
        openWindow(from);
        err = "That company isn't on your account any more.";
        renderAll();
      });
      return;
    }
    var current = byId(id) || active();
    if (!current) { openAdd(from); return; }
    openWindow(from);
    cardMode = "people";
    showing = current.id;
    people = null;
    loadPeople(current.id);
    renderAll();
  }
  /** The companies you were added to by others. */
  function openJoined(from) { openWindow(from); renderAll(); }

  function applyCreated(company) {
    replaceCompany(company);
    state.activeId = company.id;
    try { localStorage.setItem(KEY, company.id); } catch (e) { /* private mode */ }
    adding = false;
    busy = false;
    err = "";
    draftUrl = "";
    draftName = "";
    editingId = "";
    showing = "";
    // From a website there are lines to check first. Else the next thing is who is in it: a company is who you share with.
    cardMode = company && company.lines && company.lines.length ? "edit" : "people";
    if (cardMode === "people") { people = null; loadPeople(company.id); }
    renderAll();
    emit();
  }

  function readJson(r) {
    return r.json().then(function (d) { return { ok: r.ok, status: r.status, data: d }; })
      .catch(function () { return { ok: false, status: r.status, data: {} }; });
  }

  function create(name) {
    err = "";
    busy = true;
    renderAll();
    fetch("/api/buzzy/companies", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ name: name }),
    }).then(readJson).then(function (res) {
      busy = false;
      if (res.status === 401) { err = "Sign in to add a company."; renderAll(); return; }
      var company = res.data && res.data.company;
      if (!res.ok || !company) { err = (res.data && res.data.error) || "Couldn't add that company."; renderAll(); return; }
      applyCreated(company);
    }).catch(function () {
      busy = false;
      err = "Couldn't add that company. Try again.";
      renderAll();
    });
  }

  function createFromWebsite(url) {
    err = "";
    busy = true;
    renderAll();
    fetch("/api/buzzy/companies/from-website", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ url: url, name: draftName }),
    }).then(readJson).then(function (res) {
      busy = false;
      if (res.status === 401) { err = "Sign in to add a company."; adding = true; renderAll(); return; }
      var company = res.data && res.data.company;
      if (!res.ok || !company) {
        err = (res.data && res.data.error) || "BeeZilla couldn't read that website.";
        adding = true;
        renderAll();
        return;
      }
      applyCreated(company);
    }).catch(function () {
      busy = false;
      adding = true;
      err = "BeeZilla couldn't read that website. Try again.";
      renderAll();
    });
  }

  function actLine(companyId, lineId, action, value) {
    if (!companyId || !lineId || busy) return;
    err = "";
    busy = true;
    fetch("/api/buzzy/companies/" + encodeURIComponent(companyId) + "/lines", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ lineId: lineId, action: action, value: value }),
    }).then(readJson).then(function (res) {
      busy = false;
      if (res.status === 401) { err = "Sign in to keep this line."; renderAll(); return; }
      var company = res.data && res.data.company;
      if (!res.ok || !company) { err = (res.data && res.data.error) || "Couldn't update that line."; renderAll(); return; }
      editingId = "";
      replaceCompany(company);
      renderAll();
      emit();
    }).catch(function () {
      busy = false;
      err = "Couldn't update that line. Try again.";
      renderAll();
    });
  }

  function saveCompanyDetails(companyId, name, oneLiner) {
    if (!companyId || busy) return;
    err = "";
    busy = true;
    fetch("/api/buzzy/companies/" + encodeURIComponent(companyId), {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ name: name, one_liner: oneLiner }),
    }).then(readJson).then(function (res) {
      busy = false;
      if (res.status === 401) { err = "Sign in to edit this company."; renderAll(); return; }
      var company = res.data && res.data.company;
      if (!res.ok || !company) { err = (res.data && res.data.error) || "Couldn't save the company."; renderAll(); return; }
      replaceCompany(company);
      renderAll();
      emit();
    }).catch(function () {
      busy = false;
      err = "Couldn't save the company. Try again.";
      renderAll();
    });
  }

  var api = {
    ready: function () { return state.ready; },
    list: function () { return state.companies.slice(); },
    active: active,
    activeId: function () { return state.activeId; },
    // The chrome's dropdown needs to switch companies without rendering tabs.
    select: select,
    openAdd: openAdd,
    openPeople: openPeople,
    openJoined: openJoined,
    joined: function () { return joined.slice(); },
    onChange: function (fn) {
      listeners.push(fn);
      if (state.ready) {
        try { fn(active()); } catch (e) { /* page owns its error */ }
      }
    },
    mount: function (el) {
      if (!el || mounts.indexOf(el) >= 0) return;
      mounts.push(el);
      if (state.ready) renderInto(el);
    },
  };
  window.BZCompanies = api;

  function boot() {
    injectStyle();
    // BZ-23: this used to be an unscoped getElementById("companyTabs"), which can
    // hand back a copy sitting inside #bzPageCache (soft nav keeps the previous
    // page alive there) instead of the live page's own node — the mount then
    // renders into a display:none subtree and the visible control is empty.
    // Only ever mount into the live page.
    var el = document.querySelector("#bzPage #companyTabs") ||
             (function () {
               var cand = document.getElementById("companyTabs");
               if (cand && (cand.closest("#bzPageCache") || cand.closest("#bzChrome"))) return null;
               return cand;
             })();
    if (el) api.mount(el);
    if (!state.started) { state.started = true; load(); }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
