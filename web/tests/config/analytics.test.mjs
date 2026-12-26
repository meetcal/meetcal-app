import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const ORIGIN = "https://www.meetcal.app";
const source = await readFile(new URL("../../public/posthog-init.js", import.meta.url), "utf8");

function analyticsConfig() {
  const scripts = [];
  const document = { createElement: () => ({}), head: { append: (script) => scripts.push(script.src) } };
  const window = {
    __MEETCAL_POSTHOG_CONFIG__: { apiKey: "key" },
    location: { origin: ORIGIN },
  };
  vm.runInNewContext(source, { window, document });
  assert.deepEqual(scripts, ["https://us-assets.i.posthog.com/static/array.js"]);
  const [[apiKey, options, name]] = window.posthog._i;
  assert.deepEqual([apiKey, name], ["key", "posthog"]);
  return options;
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
    $elements_chain: "a.result-row:",
    $external_click_url: "https://apps.apple.com/app/id1",
  });
});

const clicked = (chain) => sent({ event: "$autocapture", properties: { $el_text: "Jane Doe", $elements_chain: chain } }).properties;

test("a click sent as one string, as PostHog's server asks, holds the same tags, classes and places and nothing else", () => {
  assert.deepEqual(
    clicked(
      'a.result-row:attr__aria-label="Results of \\"Jane; Doe\\""attr__class="result-row"attr__href="/results?athlete=Jane+Doe"href="/results?athlete=Jane+Doe"nth-child="2"nth-of-type="1"text="Jane Doe";main:attr_id="Jane"nth-child="1"nth-of-type="1"',
    ),
    { $elements_chain: 'a.result-row:attr__class="result-row"nth-child="2"nth-of-type="1";main:nth-child="1"nth-of-type="1"' },
  );
});

test("a clicked element that cannot be cleaned is not described at all", () => {
  for (const chain of ['a:nth-child="1"text="Jane Doe\\"zone="x"', 'a:attr__xlink:href="/results?athlete=Jane"nth-child="1"', "Jane Doe"]) {
    assert.deepEqual(clicked(chain), {});
  }
});

test("nothing that before_send does not see is sent: no feature-flag request, recording or survey", () => {
  const config = analyticsConfig();
  assert.equal(config.advanced_disable_flags, true);
  assert.equal(config.disable_session_recording, true);
  assert.equal(config.disable_surveys, true);
});
