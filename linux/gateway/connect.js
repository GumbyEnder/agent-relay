(function () {
  "use strict";
  if (typeof window.BroadcastChannel !== "function") return;
  var channel = new window.BroadcastChannel("beezilla-connect");
  channel.postMessage({ ok: false });
  channel.close();
}());
