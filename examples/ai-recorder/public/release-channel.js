(function () {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    !window.location ||
    window.location.hostname !== "recorder-staging.innosage.co"
  ) {
    return;
  }

  if (document.querySelector('[data-testid="carbon-release-channel"]')) {
    return;
  }

  var banner = document.createElement("div");
  banner.className = "carbon-release-channel";
  banner.setAttribute("role", "note");
  banner.setAttribute("aria-label", "Release channel");
  banner.setAttribute("data-testid", "carbon-release-channel");

  var inner = document.createElement("div");
  inner.className = "carbon-release-channel-inner";

  var badge = document.createElement("span");
  badge.className = "carbon-release-channel-badge";
  badge.textContent = "Experimental Staging";

  var copy = document.createElement("span");
  copy.className = "carbon-release-channel-copy";
  copy.textContent = "New changes arrive here first.";

  inner.appendChild(badge);
  inner.appendChild(copy);
  banner.appendChild(inner);

  function mount() {
    var body = document.body;
    if (!body || document.querySelector('[data-testid="carbon-release-channel"]')) {
      return;
    }
    body.classList.add("carbon-has-release-channel");
    body.insertBefore(banner, body.firstChild);
  }

  if (document.body) {
    mount();
  } else {
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  }
})();
