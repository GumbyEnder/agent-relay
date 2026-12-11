(function () {
  "use strict";
  var match = /^#code=([ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5})$/i.exec(window.location.hash);
  if (!match) return;
  var input = document.getElementById("code");
  if (input) input.value = match[1].toUpperCase();
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
}());
