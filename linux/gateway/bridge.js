(function () {
  "use strict";

  var connectPending;
  var connectUnavailable = "BeeZilla account connection arrives with device sign-in. My own key works today.";

  function fail(error) {
    return { ok: false, error: error };
  }

  function call(area, action, value, onFailure) {
    return Promise.resolve().then(function () {
      return window.fetch("/_bz/bridge/" + area + "/" + action, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value === undefined ? null : value)
      });
    }).then(function (response) {
      if (response.status === 401) {
        var expired = fail("Sign in to BeeZilla again to continue.");
        if (onFailure) onFailure(expired);
        var next = window.location.pathname + window.location.search;
        window.location.assign("/_bz/login?next=" + encodeURIComponent(next));
        return expired;
      }
      return response.json().then(function (answer) {
        return answer && typeof answer.ok === "boolean" ? answer : fail("BeeZilla returned an unexpected response.");
      });
    }).catch(function () {
      var unavailable = fail("BeeZilla could not reach the server. Try again.");
      if (onFailure) onFailure(unavailable);
      return unavailable;
    });
  }

  function method(area, action) {
    return function (payload) { return call(area, action, payload); };
  }

  function connect(area, action) {
    if (connectPending) return connectPending;
    if (typeof window.BroadcastChannel !== "function") {
      return Promise.resolve(fail("This browser cannot receive the sign-in result."));
    }
    var listener = new window.BroadcastChannel("beezilla-connect");
    var finish;
    connectPending = new Promise(function (resolve) {
      var timer = window.setTimeout(function () { finish(fail("Sign-in was not completed.")); }, 15 * 60 * 1000);
      finish = function (answer) {
        window.clearTimeout(timer);
        listener.close();
        connectPending = null;
        resolve(answer);
      };
      listener.onmessage = function (message) {
        var answer = message.data;
        if (answer && typeof answer.ok === "boolean") {
          finish(answer.ok || answer.error ? answer : fail(connectUnavailable));
        }
      };
    });
    // Open while the click still grants popup access. The API request can check
    // whether the owner session is still valid while the tab loads.
    var result = connectPending;
    window.open("/_bz/connect", "_blank", "noopener,noreferrer");
    call(area, action, null, function (failure) {
      if (connectPending === result) finish(failure);
    });
    return result;
  }

  window.beezilla = {
    server: true,
    settings: {
      get: method("settings", "get"),
      saveInference: method("settings", "saveInference"),
      saveSearch: method("settings", "saveSearch"),
      saveMusic: method("settings", "saveMusic"),
      clear: method("settings", "clear"),
      connect: function () { return connect("settings", "connect"); }
    },
    account: {
      refresh: method("account", "refresh"),
      signin: function () { return connect("account", "signin"); },
      signout: method("account", "signout")
    },
    updates: {
      status: method("updates", "status"),
      check: method("updates", "check"),
      download: method("updates", "download"),
      install: method("updates", "install")
    },
    app: {
      version: method("app", "version"),
      logs: method("app", "logs"),
      openLogs: function () {
        window.open("/_bz/logs", "_blank", "noopener,noreferrer");
        return call("app", "openLogs");
      },
      log: method("app", "log")
    }
  };
}());
