(function () {
  "use strict";

  var code = document.getElementById("connect-code");
  var approve = document.getElementById("connect-approve");
  var status = document.getElementById("connect-status");
  var start = document.getElementById("connect-start");
  var busy = false;
  var announced = false;

  function show(text) {
    if (status.textContent !== text) status.textContent = text;
  }

  function render(state) {
    var pending = state.state === "pending";
    var connected = state.state === "connected" && !state.lastError;
    code.hidden = approve.hidden = !pending;
    code.textContent = pending ? state.userCode : "";
    if (pending) approve.href = state.verificationUriComplete;
    else approve.removeAttribute("href");
    start.hidden = pending || connected;
    start.textContent = state.lastError ? "Start again" : "Start sign-in";
    show(state.lastError || (pending ? "Waiting for approval…" :
      connected ? "Connected — you can close this tab." : "Start to get a device sign-in code."));
    if (connected && !announced && typeof window.BroadcastChannel === "function") {
      announced = true;
      var channel = new window.BroadcastChannel("beezilla-connect");
      channel.postMessage({ ok: true, account: state.account });
      channel.close();
    }
  }

  function json(response) {
    if (response.status === 401) {
      window.location.replace("/_bz/login?next=%2F_bz%2Fconnect");
      return null;
    }
    if (!response.ok) throw new Error();
    return response.json();
  }

  function poll() {
    if (busy) {
      window.setTimeout(poll, 2000);
      return;
    }
    window.fetch("/_bz/connect/status", { credentials: "same-origin", cache: "no-store" })
      .then(json).then(function (state) { if (state && !busy) render(state); })
      .catch(function () { if (!busy) show("Could not check approval. Retrying…"); })
      .then(function () { window.setTimeout(poll, 2000); });
  }

  start.addEventListener("click", function () {
    if (busy) return;
    start.disabled = busy = true;
    show("Getting a sign-in code…");
    window.fetch("/_bz/bridge/account/signin", {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "null"
    }).then(json).then(function (result) {
      if (!result) return;
      if (result.ok) render(Object.assign({ state: "pending" }, result.data));
      else render({ state: "error", lastError: result.error });
    }).catch(function () {
      show("Could not start sign-in. Try again.");
    }).then(function () {
      start.disabled = busy = false;
    });
  });

  poll();
}());
