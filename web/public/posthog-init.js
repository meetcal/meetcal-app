(function () {
  var config = window.__MEETCAL_POSTHOG_CONFIG__ || {};
  var apiKey = config.apiKey;
  var apiHost = config.apiHost || "https://us.i.posthog.com";

  if (!apiKey || window.posthog) {
    return;
  }

  (function (t, e) {
    var o;
    var n;
    var p;
    var r;
    e.__SV = 1;
    window.posthog = e;
    e._i = [];
    e.init = function (i, s, a) {
      function g(t, e) {
        var o = e.split(".");
        if (o.length == 2) {
          t = t[o[0]];
          e = o[1];
        }
        t[e] = function () {
          t.push([e].concat(Array.prototype.slice.call(arguments, 0)));
        };
      }

      p = t.createElement("script");
      p.type = "text/javascript";
      p.crossOrigin = "anonymous";
      p.async = true;
      p.src = s.api_host.replace(".i.posthog.com", "-assets.i.posthog.com") + "/static/array.js";
      r = t.getElementsByTagName("script")[0];
      r.parentNode.insertBefore(p, r);

      var u = e;
      if (a !== undefined) {
        u = e[a] = [];
      } else {
        a = "posthog";
      }
      u.people = u.people || [];
      u.toString = function (t) {
        var e = "posthog";
        if (a !== "posthog") {
          e += "." + a;
        }
        if (!t) {
          e += " (stub)";
        }
        return e;
      };
      u.people.toString = function () {
        return u.toString(1) + ".people (stub)";
      };
      o = "init capture identify alias people.set people.set_once set_config register register_once unregister opt_out_capturing has_opted_out_capturing opt_in_capturing reset isFeatureEnabled onFeatureFlags reloadFeatureFlags getFeatureFlag getFeatureFlagPayload group".split(" ");
      for (n = 0; n < o.length; n++) {
        g(u, o[n]);
      }
      e._i.push([i, s, a]);
    };
  })(document, window.posthog || []);

  function withoutQuery(text) {
    return text.split(window.location.origin).map(function (part, index) {
      return index === 0 ? part : part.replace(/^([^?#\s"]*)[?#][^\s"]*/, "$1");
    }).join(window.location.origin);
  }

  function withoutPageQueries(value) {
    if (typeof value === "string") return withoutQuery(value);
    if (Array.isArray(value)) return value.map(withoutPageQueries);
    if (!value || Object.prototype.toString.call(value) !== "[object Object]") return value;
    return Object.fromEntries(Object.entries(value).map(function (entry) {
      return [withoutQuery(entry[0]), withoutPageQueries(entry[1])];
    }));
  }

  var KEPT_ELEMENT_FIELDS = ["tag_name", "classes", "attr__class", "nth_child", "nth_of_type"];
  var KEPT_CHAIN_ATTRIBUTES = ["attr__class", "nth-child", "nth-of-type"];
  var CHAIN_ATTRIBUTE = /([^\s"=:;]+)="(?:\\"|[^"])*"/g;
  var CHAIN_OF_TAGS_CLASSES_AND_PLACES =
    /^(?:[\w-]+(?:\.[\w-]+)*(?::(?:(?:attr__class|nth-child|nth-of-type)="[\w -]*")*)?(?:;|$))+$/;

  function elementsWithoutContent(elements) {
    return elements.map(function (element) {
      return Object.fromEntries(Object.entries(element).filter(function (entry) {
        return KEPT_ELEMENT_FIELDS.includes(entry[0]);
      }));
    });
  }

  function chainWithoutContent(chain) {
    var kept = chain.replace(CHAIN_ATTRIBUTE, function (attribute, name) {
      return KEPT_CHAIN_ATTRIBUTES.includes(name) ? attribute : "";
    });
    return CHAIN_OF_TAGS_CLASSES_AND_PLACES.test(kept) ? kept : null;
  }

  function withoutElementContent(event) {
    if (!event || !event.properties) return event;
    var kept = Object.assign({}, event.properties);
    delete kept.$el_text;
    if (kept.$elements) kept.$elements = elementsWithoutContent(kept.$elements);
    if (kept.$elements_chain) {
      kept.$elements_chain = chainWithoutContent(kept.$elements_chain);
      if (kept.$elements_chain === null) delete kept.$elements_chain;
    }
    return Object.assign({}, event, { properties: kept });
  }

  window.posthog.init(apiKey, {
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
  });
})();
