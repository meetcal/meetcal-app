use crate::components::organization::{CONTACT_EMAIL, GITHUB_URL, INSTAGRAM_URL, LEGAL_NAME, NAME};
use crate::components::plans::{CURRENCY, PLANS, Plan};
use crate::components::seo::{SITE_URL, metadata_for_path};
use crate::components::store_links::{APP_STORE_URL, PLAY_STORE_URL};
use crate::routes::catalog::{DATA_HOME, DATA_PAGES, WRAPPED};
use crate::routes::{PRICING_PATH, SCHEDULE_BUILDER_PATH};
use serde_json::{Value, json};

const HOME: &str = "/";
const LOGO_PATH: &str = "/web-app-manifest-512x512.png";
const LOGO_SIZE: u32 = 512;

fn url(path: &str) -> String {
    format!("{SITE_URL}{path}")
}

fn entity(name: &str) -> String {
    url(&format!("/#{name}"))
}

pub fn structured_data(path: &str) -> Option<String> {
    let page = metadata_for_path(path);
    if !page.canonical {
        return None;
    }
    let mut graph = Vec::new();
    match path {
        HOME => graph.extend([organization(), website(), mobile_application()]),
        "/features" | PRICING_PATH => graph.push(mobile_application()),
        "/wrapped" | SCHEDULE_BUILDER_PATH => {
            graph.push(web_application(path, page.name, page.description));
        }
        _ => {}
    }
    if path != HOME {
        graph.push(breadcrumbs(path));
    }
    let data = json!({ "@context": "https://schema.org", "@graph": graph });
    Some(data.to_string().replace('<', "\\u003c"))
}

fn organization() -> Value {
    json!({
        "@type": "Organization",
        "@id": entity("organization"),
        "name": NAME,
        "legalName": LEGAL_NAME,
        "url": url(HOME),
        "logo": {
            "@type": "ImageObject",
            "url": url(LOGO_PATH),
            "width": LOGO_SIZE,
            "height": LOGO_SIZE,
        },
        "sameAs": [INSTAGRAM_URL, GITHUB_URL],
        "contactPoint": {
            "@type": "ContactPoint",
            "contactType": "customer support",
            "email": CONTACT_EMAIL,
        },
    })
}

fn website() -> Value {
    json!({
        "@type": "WebSite",
        "@id": entity("website"),
        "name": NAME,
        "url": url(HOME),
        "publisher": { "@id": entity("organization") },
    })
}

fn publisher() -> Value {
    json!({ "@type": "Organization", "@id": entity("organization"), "name": NAME, "url": url(HOME) })
}

fn mobile_application() -> Value {
    json!({
        "@type": "MobileApplication",
        "@id": entity("app"),
        "name": NAME,
        "operatingSystem": "iOS, Android",
        "applicationCategory": "SportsApplication",
        "url": url(HOME),
        "image": url(LOGO_PATH),
        "downloadUrl": [APP_STORE_URL, PLAY_STORE_URL],
        "installUrl": [APP_STORE_URL, PLAY_STORE_URL],
        "offers": PLANS.iter().map(offer).collect::<Vec<_>>(),
        "publisher": publisher(),
    })
}

fn offer(plan: &Plan) -> Value {
    let mut offer = json!({
        "@type": "Offer",
        "name": format!("{} on {}", plan.label, plan.available_on),
        "price": plan.price,
        "priceCurrency": CURRENCY,
        "url": url(PRICING_PATH),
    });
    if let (Some(months), Some(fields)) = (plan.billing_months, offer.as_object_mut()) {
        fields.insert(
            "priceSpecification".to_owned(),
            json!({
                "@type": "UnitPriceSpecification",
                "price": plan.price,
                "priceCurrency": CURRENCY,
                "referenceQuantity": {
                    "@type": "QuantitativeValue",
                    "value": months,
                    "unitCode": "MON",
                },
            }),
        );
    }
    offer
}

fn web_application(path: &str, name: &str, description: &str) -> Value {
    json!({
        "@type": "WebApplication",
        "@id": format!("{}#app", url(path)),
        "name": format!("{NAME} {name}"),
        "description": description,
        "url": url(path),
        "applicationCategory": "SportsApplication",
        "operatingSystem": "Any",
        "browserRequirements": "Requires JavaScript",
        "offers": { "@type": "Offer", "price": "0", "priceCurrency": CURRENCY },
        "publisher": publisher(),
    })
}

fn breadcrumbs(path: &str) -> Value {
    let is_data_page = path != WRAPPED.path && DATA_PAGES.iter().any(|page| page.path == path);
    let trail = [
        Some(HOME),
        is_data_page.then_some(DATA_HOME.path),
        Some(path),
    ];
    let items = trail
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(index, path)| {
            json!({
                "@type": "ListItem",
                "position": index + 1,
                "name": metadata_for_path(path).name,
                "item": url(path),
            })
        })
        .collect::<Vec<_>>();
    json!({ "@type": "BreadcrumbList", "itemListElement": items })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::components::seo::shell_paths;

    fn graph(path: &str) -> Vec<Value> {
        let data: Value = serde_json::from_str(&structured_data(path).unwrap()).unwrap();
        assert_eq!(data["@context"], "https://schema.org");
        data["@graph"].as_array().unwrap().clone()
    }

    fn types(path: &str) -> Vec<String> {
        graph(path)
            .iter()
            .map(|entity| entity["@type"].as_str().unwrap().to_owned())
            .collect()
    }

    fn urls_in(value: &Value, found: &mut Vec<String>) {
        match value {
            Value::String(text) if text.starts_with("http") => found.push(text.clone()),
            Value::Array(items) => items.iter().for_each(|item| urls_in(item, found)),
            Value::Object(fields) => fields.values().for_each(|field| urls_in(field, found)),
            Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
        }
    }

    #[test]
    fn each_page_describes_what_it_is() {
        assert_eq!(types("/"), ["Organization", "WebSite", "MobileApplication"]);
        for path in ["/features", PRICING_PATH] {
            assert_eq!(types(path), ["MobileApplication", "BreadcrumbList"]);
        }
        for path in ["/wrapped", SCHEDULE_BUILDER_PATH] {
            assert_eq!(types(path), ["WebApplication", "BreadcrumbList"]);
        }
        assert_eq!(types("/privacy"), ["BreadcrumbList"]);
        assert_eq!(structured_data("/missing"), None);
    }

    #[test]
    fn a_breadcrumb_trail_runs_from_home_to_the_page() {
        for path in shell_paths().filter(|path| *path != HOME) {
            let trail = graph(path).pop().unwrap()["itemListElement"].clone();
            let items = trail.as_array().unwrap();
            assert_eq!(items[0]["item"], "https://www.meetcal.app/");
            assert_eq!(items.last().unwrap()["item"], url(path));
            for (index, item) in items.iter().enumerate() {
                assert_eq!(item["position"], index + 1);
                assert!(!item["name"].as_str().unwrap().is_empty());
            }
        }
        assert_eq!(
            graph("/records")[0]["itemListElement"][1]["name"],
            "Competition Data"
        );
    }

    #[test]
    fn every_site_url_is_canonical_and_the_rest_are_known_profiles_and_stores() {
        let known = [
            "https://schema.org",
            INSTAGRAM_URL,
            GITHUB_URL,
            APP_STORE_URL,
            PLAY_STORE_URL,
        ];
        for path in shell_paths() {
            let mut urls = Vec::new();
            graph(path)
                .iter()
                .for_each(|entity| urls_in(entity, &mut urls));
            for found in urls {
                assert!(
                    found.starts_with("https://www.meetcal.app/")
                        || known.contains(&found.as_str()),
                    "{path}: {found}"
                );
            }
        }
    }

    #[test]
    fn the_app_offers_are_the_published_plans() {
        let app = graph("/features").remove(0);
        let offers = app["offers"].as_array().unwrap();
        assert_eq!(offers.len(), PLANS.len());
        for (offer, plan) in offers.iter().zip(PLANS) {
            assert_eq!(offer["price"], plan.price);
            assert_eq!(offer["priceCurrency"], "USD");
        }
        assert_eq!(
            offers[1]["priceSpecification"]["referenceQuantity"]["value"],
            1
        );
    }

    #[test]
    fn the_data_cannot_close_its_script_element() {
        for path in shell_paths() {
            assert!(!structured_data(path).unwrap().contains('<'));
        }
    }
}
