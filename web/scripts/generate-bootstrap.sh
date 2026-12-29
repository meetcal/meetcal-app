#!/usr/bin/env bash

set -euo pipefail

dist_dir="${TRUNK_STAGING_DIR:?Trunk must provide TRUNK_STAGING_DIR}"
html_file="${TRUNK_HTML_FILE:?Trunk must provide TRUNK_HTML_FILE}"
web_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
shells_dir="${web_dir}/shells"
schedule_builder_stem="schedule-builder"
paint_patience_ms=3000
shopt -s nullglob

case "$(basename "${html_file}")" in
  index.html) app="meetcal-web" ;;
  schedule-builder.html) app="meetcal-web-schedule-builder" ;;
  *)
    echo "No MeetCal app is built from ${html_file}" >&2
    exit 1
    ;;
esac

javascript_candidates=("${dist_dir}/${app}"-[0-9a-f]*.js)
wasm_candidates=("${dist_dir}/${app}"-[0-9a-f]*_bg.wasm)
snippet_candidates=("${dist_dir}"/snippets/meetcal-web-*/src/*.js)

if [[ ${#javascript_candidates[@]} -ne 1 || ${#wasm_candidates[@]} -ne 1 || ${#snippet_candidates[@]} -eq 0 ]]; then
  echo "Expected one ${app} JavaScript loader, one Wasm binary and its snippets in ${dist_dir}" >&2
  exit 1
fi

content_hash() {
  sha256sum | cut -c1-16
}

snippet_dir="$(dirname "$(dirname "${snippet_candidates[0]}")")"
snippet_crate="$(basename "${snippet_dir}")"
snippet_hash="$(cd "${snippet_dir}" && find . -type f -print | LC_ALL=C sort | xargs cat | content_hash)"
hashed_snippet_crate="${snippet_crate}-${snippet_hash}"
mv "${snippet_dir}" "${dist_dir}/snippets/${hashed_snippet_crate}"
sed -i -E "s#(from ?[\"']\./snippets/)${snippet_crate}/#\1${hashed_snippet_crate}/#g" "${javascript_candidates[0]}"
javascript_file="${app}-$(content_hash < "${javascript_candidates[0]}").js"
mv "${javascript_candidates[0]}" "${dist_dir}/${javascript_file}"

wasm_file="$(basename "${wasm_candidates[0]}")"
snippet_paths=""
for snippet in "${dist_dir}/snippets/${hashed_snippet_crate}"/src/*.js; do
  snippet_paths+="${snippet#"${dist_dir}"} "
done

cat > "${dist_dir}/app-bootstrap.js" <<EOF
const shell = document.getElementById("app-loading");
const prerendered = document.getElementById("app-prerendered");

function showLoadError() {
  if (!shell) return;
  shell.setAttribute("role", "alert");
  const message = shell.querySelector("[data-app-loading-message]");
  if (message) {
    message.className = "app-loading-error";
    message.textContent = "MeetCal couldn\u2019t load. Check your connection and try again.";
  }
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "app-loading-retry";
  retry.textContent = "Try again";
  retry.addEventListener("click", () => location.reload());
  shell.appendChild(retry);
}

async function startApp() {
  const binary = fetch("/${wasm_file}");
  binary.catch(() => {});
  try {
    const bindings = await import("/${javascript_file}");
    const wasm = await bindings.default({ module_or_path: binary });
    window.wasmBindings = bindings;
    const readingContent = prerendered?.querySelector("#main-content")?.contains(document.activeElement);
    prerendered?.remove();
    shell?.remove();
    dispatchEvent(new CustomEvent("TrunkApplicationStarted", { detail: { wasm } }));
    if (readingContent) document.getElementById("main-content")?.focus({ preventScroll: true });
  } catch (error) {
    console.error("MeetCal failed to load", error);
    showLoadError();
  }
}

document.addEventListener("click", (click) => {
  if (!(click.target instanceof Element) || !click.target.closest(".skip-link")) return;
  const content = document.getElementById("main-content");
  if (!content) return;
  click.preventDefault();
  content.focus({ preventScroll: true });
  content.scrollIntoView();
});

function afterFirstPaint(start) {
  if (document.hidden || !PerformanceObserver.supportedEntryTypes?.includes("paint")) {
    start();
    return;
  }
  let patience;
  const painted = new PerformanceObserver((entries) => {
    if (entries.getEntriesByName("first-contentful-paint").length > 0) begin();
  });
  function begin() {
    painted.disconnect();
    clearTimeout(patience);
    start();
  }
  patience = setTimeout(begin, ${paint_patience_ms});
  painted.observe({ type: "paint", buffered: true });
}

if (document.querySelector('link[rel="preload"][as="fetch"]')) startApp();
else afterFirstPaint(startApp);
EOF
cat "${web_dir}/scripts/products-menu.js" >> "${dist_dir}/app-bootstrap.js"

if [[ "${app}" == "meetcal-web" ]]; then
  {
    echo 'const graphs = {'
    while IFS='|' read -r stem path _; do
      [[ -n "${path}" && "${stem}" != "${schedule_builder_stem}" ]] || continue
      printf '"%s":' "${path}"
      cat "${shells_dir}/${stem}.jsonld"
      echo ','
    done < "${shells_dir}/routes.txt"
    cat <<'EOF'
};
const pageUrl = document.getElementById("meta-og-url");
let currentPath = new URL(pageUrl.content).pathname;
new MutationObserver(() => {
  const path = new URL(pageUrl.content).pathname;
  if (path === currentPath) return;
  currentPath = path;
  const existing = document.getElementById("structured-data");
  if (!graphs[path]) {
    existing?.remove();
    return;
  }
  const script = existing ?? document.createElement("script");
  script.id = "structured-data";
  script.type = "application/ld+json";
  script.textContent = JSON.stringify(graphs[path]);
  if (!existing) document.head.append(script);
}).observe(pageUrl, { attributes: true, attributeFilter: ["content"] });
EOF
  } >> "${dist_dir}/app-bootstrap.js"
fi

if [[ -n "${POSTHOG_API_KEY:-}" ]]; then
  if [[ ! "${POSTHOG_API_KEY}" =~ ^phc_[A-Za-z0-9_-]+$ ]]; then
    echo "POSTHOG_API_KEY must be a public PostHog project token" >&2
    exit 1
  fi
  {
    cat "${web_dir}/scripts/analytics.js"
    printf '\nconfigureAnalytics("%s", new Set([\n' "${POSTHOG_API_KEY}"
    awk -F'|' '$2 ~ /^\/[a-z-]*$/ && $2 != "/link" && $2 != "/submit-meet" { printf "  \"%s\",\n", $2 }' "${shells_dir}/routes.txt"
    printf ']));\n'
  } >> "${dist_dir}/app-bootstrap.js"
fi

bootstrap_hash="$(sha256sum "${dist_dir}/app-bootstrap.js" | cut -c1-16)"
bootstrap_file="app-bootstrap-${bootstrap_hash}.js"
mv "${dist_dir}/app-bootstrap.js" "${dist_dir}/${bootstrap_file}"

template="$(mktemp)"
trap 'rm -f "${template}"' EXIT
BOOTSTRAP_FILE="${bootstrap_file}" \
BUILT_DOCUMENT="${dist_dir}/index.html" \
  perl -0pe '
    BEGIN {
      open(my $built, "<:raw", $ENV{BUILT_DOCUMENT}) or die "Trunk wrote no index.html\n";
      our $document = do { local $/; <$built> };
    }
    our $document;
    my @sheets = map {
      my ($href) = m{\bhref="?([^">\s]+)};
      my ($integrity) = m{\bintegrity="?([^">\s]+)};
      qq{<link rel="stylesheet" href="$href" integrity="$integrity" />};
    } $document =~ m{<link\b(?=[^>]*\brel="?stylesheet)[^>]*>}g;
    @sheets or die "Trunk linked no stylesheet\n";
    my @reloader = grep { !m{/app-bootstrap\.js} } $document =~ m{<script\b.*?</script>}gs;
    s{\n[ \t]*<link data-trunk[^>]*>}{}g;
    s{(?=\n[ \t]*</head>)}{join "", map { "\n    $_" } @sheets}e;
    s{(?=</body>)}{join "", @reloader}e;
    s{<script type="module" src="/app-bootstrap\.js"></script>}{<script type="module" src="/$ENV{BOOTSTRAP_FILE}"></script>}
      or die "index.html has no app-bootstrap.js script\n";
  ' "${web_dir}/$(basename "${html_file}")" > "${template}"

preload_links() {
  local file
  for file in "/${javascript_file}" ${snippet_paths}; do
    printf '<link rel="modulepreload" href="%s" />\n    ' "${file}"
  done
  printf '<link rel="preload" href="/%s" as="fetch" type="application/wasm" crossorigin />\n    ' "${wasm_file}"
}

seo_dir="${dist_dir}/seo"
build_year="$(date -u +%Y)"
mkdir -p "${seo_dir}"

render_page() {
  local stem="$1"
  local path="$2"
  local title="$3"
  local description="$4"
  local robots="$5"
  local app_loads="$6"
  local output="$7"
  local canonical=""
  if [[ -n "${path}" ]]; then
    canonical="https://www.meetcal.app${path}"
  fi
  local preloads=""
  case "${app_loads}" in
    after-paint) ;;
    with-page) preloads="$(preload_links)" ;;
    *)
      echo "${stem} does not say when its app loads: ${app_loads}" >&2
      exit 1
      ;;
  esac

  PAGE_TITLE="${title}" \
  PAGE_DESCRIPTION="${description}" \
  PAGE_ROBOTS="${robots}" \
  PAGE_CANONICAL="${canonical}" \
  PAGE_SHELL="${shells_dir}/${stem}.html" \
  PAGE_STRUCTURED_DATA="${shells_dir}/${stem}.jsonld" \
  PAGE_PRELOADS="${preloads}" \
  BUILD_YEAR="${build_year}" \
    perl -0pe '
      my $og_url = $ENV{PAGE_CANONICAL} ne "" ? $ENV{PAGE_CANONICAL} : "https://www.meetcal.app/";
      s{<title>.*?</title>}{<title>$ENV{PAGE_TITLE}</title>}s;
      my %content = (
        "meta-description" => $ENV{PAGE_DESCRIPTION},
        "meta-robots" => $ENV{PAGE_ROBOTS},
        "meta-og-url" => $og_url,
        "meta-og-title" => $ENV{PAGE_TITLE},
        "meta-og-description" => $ENV{PAGE_DESCRIPTION},
        "meta-twitter-title" => $ENV{PAGE_TITLE},
        "meta-twitter-description" => $ENV{PAGE_DESCRIPTION},
      );
      for my $id (keys %content) {
        s{(<meta(?=[^>]*\bid="\Q$id\E")[^>]*\bcontent=")[^"]*(")}{$1$content{$id}$2}gs;
      }
      if ($ENV{PAGE_CANONICAL} eq "") {
        s{\n[ \t]*<link(?=[^>]*\bid="canonical-url")[^>]*>}{}s;
      } else {
        s{(<link(?=[^>]*\bid="canonical-url")[^>]*\bhref=")[^"]*(")}{$1$ENV{PAGE_CANONICAL}$2}gs;
      }
      sub contents_of {
        open(my $file, "<:raw", $_[0]) or die "no $_[0] for this route\n";
        my $contents = do { local $/; <$file> };
        $contents =~ s{\s+\z}{};
        return $contents;
      }
      s{(?=<script type="module" src="/app-bootstrap-)}{$ENV{PAGE_PRELOADS}}
        or die "index.html has no bootstrap script\n";
      if (-e $ENV{PAGE_STRUCTURED_DATA}) {
        my $data = contents_of($ENV{PAGE_STRUCTURED_DATA});
        s{(?=</head>)}{<script id="structured-data" type="application/ld+json">$data</script>}
          or die "index.html has no </head>\n";
      }
      my $page = contents_of($ENV{PAGE_SHELL});
      $page =~ s/\{\{build-year\}\}/$ENV{BUILD_YEAR}/g;
      s{<div id="app-prerendered"></div>}{<div id="app-prerendered" class="app-prerendered">$page</div>}
        or die "index.html has no #app-prerendered placeholder\n";
    ' "${template}" > "${output}"
}

while IFS='|' read -r stem path title description robots app_loads; do
  if [[ "${app}" == "meetcal-web-schedule-builder" ]]; then
    [[ "${stem}" == "${schedule_builder_stem}" ]] || continue
    render_page "${stem}" "${path}" "${title}" "${description}" "${robots}" "${app_loads}" "${dist_dir}/index.html"
  elif [[ "${stem}" == "${schedule_builder_stem}" ]]; then
    continue
  fi
  case "${stem}" in
    index) output="${dist_dir}/index.html" ;;
    404) output="${dist_dir}/404.html" ;;
    *) output="${seo_dir}/${stem}.html" ;;
  esac
  render_page "${stem}" "${path}" "${title}" "${description}" "${robots}" "${app_loads}" "${output}"
done < "${shells_dir}/routes.txt"

if [[ "${app}" == "meetcal-web" && "${MEETCAL_WEB_SITE_ONLY:-}" != "1" ]]; then
  builder_dist="$(mktemp -d)"
  trap 'rm -f "${template}"; rm -rf "${builder_dist}"' EXIT
  profile_flags=()
  if [[ "${TRUNK_PROFILE:-debug}" == "release" ]]; then
    profile_flags=(--release)
  fi
  (cd "${web_dir}" && env -u NO_COLOR trunk build --locked "${profile_flags[@]}" --dist "${builder_dist}" schedule-builder.html)
  builder_files=(
    "${builder_dist}"/meetcal-web-schedule-builder-*.js
    "${builder_dist}"/meetcal-web-schedule-builder-*_bg.wasm
    "${builder_dist}"/app-bootstrap-*.js
    "${builder_dist}/seo/${schedule_builder_stem}.html"
  )
  if [[ ${#builder_files[@]} -ne 4 || ! -f "${builder_dist}/seo/${schedule_builder_stem}.html" ]]; then
    echo "Expected the Schedule Builder's loader, Wasm binary, bootstrap and shell in ${builder_dist}" >&2
    exit 1
  fi
  cp "${builder_files[@]:0:3}" "${dist_dir}/"
  cp "${builder_dist}/seo/${schedule_builder_stem}.html" "${seo_dir}/"
  cp -R "${builder_dist}/snippets/." "${dist_dir}/snippets/"
  cp "${builder_dist}"/styles-*.css "${dist_dir}/"
fi
