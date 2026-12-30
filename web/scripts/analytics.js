function configureAnalytics(projectToken, routes) {
  const page = document.getElementById("meta-og-url");
  if (!page) return;
  let stopped = false;
  const preferences = document.createElement("button");
  preferences.textContent = "Cookie Preferences";
  const banner = document.createElement("aside");
  banner.className = "analytics-banner no-print";
  banner.setAttribute("aria-labelledby", "analytics-title");
  banner.tabIndex = -1;
  banner.innerHTML = `
    <div>
      <strong id="analytics-title">Allow Website Analytics?</strong>
      <p>Help improve MeetCal by sharing page names and app store clicks with PostHog.
        No tracking cookies or recordings. <a href="/privacy" rel="external">Privacy Policy</a></p>
      <div aria-live="polite"></div>
    </div>
    <div class="analytics-actions">
      <button value="decline">Decline</button>
      <button value="allow">Accept</button>
    </div>
    <button class="analytics-close" aria-label="Close Preferences">×</button>`;
  document.body.append(preferences, banner);
  showPreferencesInFooter();
  new ResizeObserver(() => {
    document.documentElement.style.setProperty("--analytics-height", `${banner.offsetHeight}px`);
  }).observe(banner);
  const status = banner.querySelector("[aria-live]");
  const preference = "meetcal:website-analytics:v1";
  let path = location.pathname;
  let allowed = false;
  let reopened = false;
  let started = false;
  let paused = true;
  let pendingView = false;

  function showPreferencesInFooter() {
    if (!stopped) document.querySelector(".footer-legal")?.append(preferences);
  }

  function readChoice() {
    try {
      return localStorage.getItem(preference);
    } catch {
      return undefined;
    }
  }

  function syncChoice() {
    const choice = readChoice();
    allowed = choice === "allow" && !stopped;
    banner.hidden = stopped || allowed || choice === "decline";
    status.textContent = choice === undefined ? "Browser storage is unavailable. Analytics are off."
      : banner.hidden ? `Analytics are ${allowed ? "on" : "off"} in this browser.` : "";
  }

  async function capture(event) {
    if (paused || !routes.has(path) || !allowed || readChoice() !== "allow") return;
    try {
      await fetch("https://us.i.posthog.com/i/v0/e/", {
        method: "POST",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
        keepalive: true,
        signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: projectToken,
          event,
          distinct_id: crypto.randomUUID(),
          properties: { $current_url: path, $process_person_profile: false, $geoip_disable: true },
        }),
      });
    } catch {
      return;
    }
  }

  function captureView() {
    if (!started) return;
    pendingView = paused && allowed;
    if (!paused) capture("$pageview");
  }

  function closeBanner() {
    banner.hidden = true;
    if (reopened) preferences.focus({ preventScroll: true });
    reopened = false;
  }

  preferences.addEventListener("click", () => {
    reopened = true;
    banner.hidden = false;
    banner.focus({ preventScroll: true });
  });
  banner.querySelector(".analytics-close").addEventListener("click", closeBanner);
  banner.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeBanner();
  });
  for (const button of banner.querySelectorAll(".analytics-actions button")) {
    button.addEventListener("click", () => {
      const wasAllowed = allowed;
      allowed = false;
      try {
        if (button.value === "decline") localStorage.removeItem(preference);
        localStorage.setItem(preference, button.value);
      } catch {
        status.textContent = "Couldn’t save your choice. Analytics are off on this page. Clear site data to reset your choice.";
        return;
      }
      syncChoice();
      closeBanner();
      if (!wasAllowed && allowed) captureView();
    });
  }
  window.addEventListener("storage", ({ key }) => {
    if (key === preference || key === null) syncChoice();
  });
  window.addEventListener("pageshow", ({ persisted }) => {
    if (persisted) syncChoice();
  });

  window.addEventListener("meetcal:pause-analytics", () => {
    paused = true;
  });
  window.addEventListener("meetcal:resume-analytics", () => {
    paused = false;
    if (pendingView) captureView();
  });
  window.addEventListener("meetcal:stop-analytics", () => {
    stopped = true;
    pendingView = false;
    preferences.remove();
    try {
      localStorage.setItem(preference, "decline");
    } finally {
      syncChoice();
    }
  });

  syncChoice();
  window.addEventListener("TrunkApplicationStarted", () => {
    banner.before(document.querySelector(".site-shell"));
    showPreferencesInFooter();
    started = true;
    captureView();
  }, { once: true });
  new MutationObserver(() => {
    const next = new URL(page.content).pathname;
    if (path === next) return;
    path = next;
    captureView();
  }).observe(page, { attributeFilter: ["content"] });
  document.addEventListener("click", (click) => {
    const link = click.target.closest?.("a");
    if (link?.hostname === "apps.apple.com") capture("ios_store_clicked");
    if (link?.hostname === "play.google.com") capture("android_store_clicked");
  });
}
