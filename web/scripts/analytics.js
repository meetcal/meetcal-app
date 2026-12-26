function configureAnalytics(projectToken, routes) {
  const footer = document.querySelector("footer.site-footer");
  const page = document.getElementById("meta-og-url");
  if (!footer || !page) return;
  const choice = document.createElement("div");
  choice.className = "analytics-choice";
  choice.innerHTML = `
    <label>
      Allow Website Analytics
      <input type="checkbox" role="switch" aria-describedby="analytics-details" />
    </label>
    <div id="analytics-details">
      Share page names and app store clicks with PostHog to improve MeetCal.
      No search terms, tracking cookies or session recordings.
    </div>
    <div aria-live="polite"></div>`;
  footer.append(choice);
  const toggle = choice.querySelector("input");
  const status = choice.querySelector('[aria-live]');
  const preference = "meetcal:website-analytics:v1";
  let path = location.pathname;

  function syncChoice() {
    try {
      toggle.checked = localStorage.getItem(preference) === "allow";
      status.textContent = "";
    } catch {
      toggle.checked = false;
      status.textContent = "Browser storage is unavailable. Analytics are off.";
    }
    return toggle.checked;
  }

  async function capture(event) {
    if (!routes.has(path) || !toggle.checked || !syncChoice()) return;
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

  toggle.addEventListener("change", () => {
    try {
      if (toggle.checked) localStorage.setItem(preference, "allow");
      else localStorage.removeItem(preference);
    } catch {
      toggle.checked = false;
      status.textContent = "Couldn’t save your choice. Analytics are off on this page. Clear site data to reset your choice.";
      return;
    }
    if (syncChoice()) capture("$pageview");
  });
  window.addEventListener("storage", ({ key }) => {
    if (key === preference || key === null) syncChoice();
  });
  window.addEventListener("pageshow", ({ persisted }) => {
    if (persisted) syncChoice();
  });

  if (syncChoice()) capture("$pageview");
  new MutationObserver(() => {
    const next = new URL(page.content).pathname;
    if (path === next) return;
    path = next;
    capture("$pageview");
  }).observe(page, { attributeFilter: ["content"] });
  document.addEventListener("click", (click) => {
    const link = click.target.closest?.("a");
    if (link?.hostname === "apps.apple.com") capture("ios_store_clicked");
    if (link?.hostname === "play.google.com") capture("android_store_clicked");
  });
}
