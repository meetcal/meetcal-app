import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const ORIGIN = "https://www.meetcal.app";
const source = await readFile(new URL("../../public/posthog-init.js", import.meta.url), "utf8");

function analyticsConfig() {
  const script = { parentNode: { insertBefore() {} } };
  const document = { createElement: () => ({}), getElementsByTagName: () => [script] };
  const window = {
    __MEETCAL_POSTHOG_CONFIG__: { apiKey: "key" },
    location: { origin: ORIGIN },
  };
  vm.runInNewContext(source, { window, document });
  return window.posthog._i[0][2] === "posthog" ? window.posthog._i[0][1] : assert.fail("PostHog was not started");
}

const sent = (event) => JSON.parse(JSON.stringify(analyticsConfig().before_send.reduce((next, clean) => clean(next), event)));

test("an event never carries the query of a MeetCal page, wherever PostHog puts the address", () => {
  const page = `${ORIGIN}/athlete-results?athlete=Jane+Doe#top`;
  const code = `${ORIGIN}/link?code=ABCD-1234`;
  const event = sent({
    event: "$pageview",
    properties: {
      $current_url: page,
      $referrer: code,
      $session_entry_url: code,
      $pathname: "/athlete-results",
      $web_vitals_LCP_event: { $current_url: page, value: 12 },
      $heatmap_data: { [page]: [{ x: 1 }] },
      $external_click_url: "https://apps.apple.com/app/id1?pt=2",
    },
    $set_once: { $initial_current_url: code },
  });
  const bare = `${ORIGIN}/athlete-results`;
  assert.deepEqual(event, {
    event: "$pageview",
    properties: {
      $current_url: bare,
      $referrer: `${ORIGIN}/link`,
      $session_entry_url: `${ORIGIN}/link`,
      $pathname: "/athlete-results",
      $web_vitals_LCP_event: { $current_url: bare, value: 12 },
      $heatmap_data: { [bare]: [{ x: 1 }] },
      $external_click_url: "https://apps.apple.com/app/id1?pt=2",
    },
    $set_once: { $initial_current_url: `${ORIGIN}/link` },
  });
});

test("a captured click names its element by tag, class and place, never by what it shows or links to", () => {
  const event = sent({
    event: "$autocapture",
    properties: {
      $event_type: "click",
      $el_text: "Jane Doe",
      $elements: [
        {
          tag_name: "a",
          $el_text: "Jane Doe",
          classes: ["result-row"],
          attr__class: "result-row",
          attr__href: "/results?athlete=Jane+Doe",
          "attr__aria-label": "Results of Jane Doe",
          nth_child: 1,
          nth_of_type: 1,
        },
      ],
      $elements_chain: 'a.result-row:text="Jane Doe"href="/results?athlete=Jane+Doe"',
      $external_click_url: "https://apps.apple.com/app/id1",
    },
  });
  assert.deepEqual(event.properties, {
    $event_type: "click",
    $elements: [{ tag_name: "a", classes: ["result-row"], attr__class: "result-row", nth_child: 1, nth_of_type: 1 }],
    $external_click_url: "https://apps.apple.com/app/id1",
  });
});
