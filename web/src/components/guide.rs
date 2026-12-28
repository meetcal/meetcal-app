use leptos::prelude::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GuideList {
    None,
    Steps(&'static [&'static str]),
    Points(&'static [&'static str]),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GuideSection {
    pub title: &'static str,
    pub text: &'static str,
    pub list: GuideList,
}

#[component]
pub fn GuideSections(sections: &'static [GuideSection]) -> impl IntoView {
    view! { <div inner_html=markup(sections)></div> }
}

fn markup(sections: &[GuideSection]) -> String {
    let mut html = String::new();
    for section in sections {
        html.push_str("<section class=\"guide-section\">");
        push_element(&mut html, "h2", section.title);
        push_element(&mut html, "p", section.text);
        let (tag, items) = match section.list {
            GuideList::None => ("", [].as_slice()),
            GuideList::Steps(steps) => ("ol", steps),
            GuideList::Points(points) => ("ul", points),
        };
        if !items.is_empty() {
            push_tag(&mut html, "<", tag);
            for item in items {
                push_element(&mut html, "li", item);
            }
            push_tag(&mut html, "</", tag);
        }
        html.push_str("</section>");
    }
    html
}

pub fn table_markup(name: &str, headers: &[&str], rows: &[&[&str]]) -> String {
    let mut html =
        String::from("<div class=\"data-table-wrap\" role=\"region\" tabindex=\"0\" aria-label=\"");
    html.push_str(name);
    html.push_str("\"><table class=\"data-table\"><thead>");
    push_row(&mut html, "th", headers);
    html.push_str("</thead><tbody>");
    for row in rows {
        push_row(&mut html, "td", row);
    }
    html.push_str("</tbody></table></div>");
    html
}

fn push_row(html: &mut String, cell: &str, texts: &[&str]) {
    html.push_str("<tr>");
    for text in texts {
        push_element(html, cell, text);
    }
    html.push_str("</tr>");
}

fn push_element(html: &mut String, tag: &str, text: &str) {
    push_tag(html, "<", tag);
    for character in text.chars() {
        match character {
            '&' => html.push_str("&amp;"),
            '<' => html.push_str("&lt;"),
            character => html.push(character),
        }
    }
    push_tag(html, "</", tag);
}

fn push_tag(html: &mut String, open: &str, tag: &str) {
    html.push_str(open);
    html.push_str(tag);
    html.push('>');
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_section_is_its_heading_its_text_and_its_list() {
        let sections = [
            GuideSection {
                title: "Rules & Limits",
                text: "a < b",
                list: GuideList::None,
            },
            GuideSection {
                title: "Steps",
                text: "Do this.",
                list: GuideList::Steps(&["One", "Two"]),
            },
        ];
        assert_eq!(
            markup(&sections),
            "<section class=\"guide-section\"><h2>Rules &amp; Limits</h2><p>a &lt; b</p></section>\
             <section class=\"guide-section\"><h2>Steps</h2><p>Do this.</p><ol><li>One</li><li>Two</li></ol></section>"
        );
    }

    #[test]
    fn a_table_is_named_and_has_a_header_row() {
        assert_eq!(
            table_markup("Sample", &["Rank", "Clean & Jerk"], &[&["1", "120"]]),
            "<div class=\"data-table-wrap\" role=\"region\" tabindex=\"0\" aria-label=\"Sample\"><table class=\"data-table\">\
             <thead><tr><th>Rank</th><th>Clean &amp; Jerk</th></tr></thead><tbody><tr><td>1</td><td>120</td></tr></tbody></table></div>"
        );
    }
}
