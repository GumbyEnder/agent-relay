(function () {
  "use strict";

  var connectPending;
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
        if (answer && answer.ok === true) {
          finish({ ok: true, data: { ok: true, account: answer.account } });
        }
      };
    });
    // Open during the click, and navigate only after obtaining a code so a
    // tab cannot report the previous connection while the new one starts.
    var result = connectPending;
    var tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    call(area, action, null, function (failure) {
      if (connectPending === result) {
        if (tab) tab.close();
        finish(failure);
      }
    }).then(function (answer) {
      if (connectPending !== result) return;
      if (!answer.ok) {
        if (tab) tab.close();
        return finish(answer);
      }
      if (tab && !tab.closed) tab.location.replace("/_bz/connect");
      else window.location.assign("/_bz/connect");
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
      refresh: function () {
        // Talk reads operation-level success inside the desktop IPC envelope.
        return call("account", "refresh").then(function (answer) {
          if (answer.ok) return { ok: true, data: { ok: true, expiresAt: answer.data.expiresAt } };
          return typeof answer.needsSignIn === "boolean" ? { ok: true, data: answer } : answer;
        });
      },
      signin: function () { return connect("account", "signin"); },
      signout: method("account", "signout")
    },
    updates: {
      status: method("updates", "status"),
      check: method("updates", "check"),
      download: function () {
        return call("updates", "download").then(function (answer) {
          if (!answer.ok && answer.command) {
            // The existing Settings panel consumes errors inside update state.
            return call("updates", "status").then(function (status) {
              if (status.ok) {
                status.data.error = answer.error;
                answer.data = status.data;
              }
              return answer;
            });
          }
          return answer;
        });
      },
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
