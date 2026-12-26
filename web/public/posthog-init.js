(function () {
  const { apiKey, apiHost = "https://us.i.posthog.com" } = window.__MEETCAL_POSTHOG_CONFIG__ || {};

  if (!apiKey || window.posthog) return;

  const origin = window.location.origin;

  const withoutQuery = (text) =>
    text.split(origin).map((part, index) => (index ? part.replace(/^([^?#\s"]*)[?#][^\s"]*/, "$1") : part)).join(origin);

  const withoutPageQueries = (value) => {
    if (typeof value === "string") return withoutQuery(value);
    if (Array.isArray(value)) return value.map(withoutPageQueries);
    if (Object.prototype.toString.call(value) !== "[object Object]") return value;
    return Object.fromEntries(Object.entries(value).map(withoutPageQueries));
  };

  const KEPT = /^(tag_name|classes|attr__class|nth[-_]child|nth[-_]of[-_]type)$/;
  const CLEAN_CHAIN = /^([\w-]+(\.[\w-]+)*(:((attr__class|nth-child|nth-of-type)="[\w -]*")*)?(;|$))+$/;

  const withoutElementContent = (event) => {
    const properties = event && event.properties;
    if (!properties) return event;
    const { $el_text, $elements, $elements_chain, ...kept } = properties;
    if ($elements) {
      kept.$elements = $elements.map((element) => Object.fromEntries(Object.entries(element).filter(([name]) => KEPT.test(name))));
    }
    const chain = $elements_chain && $elements_chain.replace(/([^\s"=:;]+)="(\\"|[^"])*"/g, (attribute, name) => (KEPT.test(name) ? attribute : ""));
    if (CLEAN_CHAIN.test(chain || "")) kept.$elements_chain = chain;
    return { ...event, properties: kept };
  };

  const options = {
    api_host: apiHost,
    advanced_disable_flags: true,
    autocapture: true,
    before_send: [withoutElementContent, withoutPageQueries],
    capture_pageview: "history_change",
    capture_performance: { web_vitals: true, network_timing: false },
    capture_dead_clicks: false,
    disable_session_recording: true,
    disable_surveys: true,
    person_profiles: "identified_only",
  };

  window.posthog = Object.assign([], { __SV: 1, people: [], _i: [[apiKey, options, "posthog"]] });

  const script = document.createElement("script");
  script.crossOrigin = "anonymous";
  script.src = `${apiHost.replace(".i.posthog.com", "-assets.i.posthog.com")}/static/array.js`;
  document.head.append(script);
})();
