//! Email bodies made fit to show.
//!
//! The simplified view is the message as lines of styled text, with no images and none of the sender's
//! colours, so nothing phones home and nothing comes out dark-on-dark. The original view is the sender's
//! HTML, cleaned of anything that runs or loads, as a whole page for a sandboxed frame; its remote images
//! are swapped for placeholders that are only filled in when the reader asks.

use std::borrow::Cow;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use base64::Engine;
use html2text::render::RichAnnotation;
use serde::Serialize;

// ---------- the simplified view ----------

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Span {
    pub text: String,
    #[serde(skip_serializing_if = "is_false")]
    pub bold: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub italic: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub code: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub strike: bool,
    /// Where it goes when clicked: `http`, `https` or `mailto` only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

fn is_false(value: &bool) -> bool {
    !value
}

/// One line of the message. A line with no spans is the gap between two paragraphs.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Line {
    #[serde(skip_serializing_if = "is_false")]
    pub heading: bool,
    /// Quoted from an earlier message.
    #[serde(skip_serializing_if = "is_false")]
    pub quote: bool,
    pub spans: Vec<Span>,
}

impl Line {
    pub fn text(&self) -> String {
        self.spans.iter().map(|span| span.text.as_str()).collect()
    }
}

/// The text with no styling, for quoting in replies when a message only has HTML.
pub fn to_plain(html: &str) -> String {
    html2text::config::plain()
        .raw_mode(true)
        .link_footnotes(false)
        .string_from_read(html.as_bytes(), 78)
        .unwrap_or_default()
}

/// The words alone, with no markers for bold or links: for the list's preview and for search.
pub fn to_words(html: &str) -> String {
    html2text::config::plain_no_decorate()
        .raw_mode(true)
        .link_footnotes(false)
        .string_from_read(html.as_bytes(), 200)
        .unwrap_or_default()
}

/// Collects lines, keeping at most one empty line between two with text and none at either end.
#[derive(Default)]
struct Lines {
    lines: Vec<Line>,
    gap: bool,
}

impl Lines {
    fn gap(&mut self) {
        self.gap = !self.lines.is_empty();
    }

    fn push(&mut self, line: Line) {
        if std::mem::take(&mut self.gap) {
            self.lines.push(Line::default());
        }
        self.lines.push(line);
    }
}

pub fn simplified_from_html(html: &str) -> Vec<Line> {
    let config = html2text::config::rich().raw_mode(true).link_footnotes(false).no_link_wrapping();
    let Ok(rendered) = config.lines_from_read(html.as_bytes(), 400) else {
        return simplified_from_text(&to_plain(html));
    };
    let mut out = Lines::default();
    for line in &rendered {
        let text: String = line.tagged_strings().map(|piece| piece.s.as_str()).collect();
        if text.trim().is_empty() {
            out.gap();
            continue;
        }
        // html2text marks headings the Markdown way; show them as headings instead.
        let marks = text.chars().take_while(|c| *c == '#').count();
        let heading = (1..=6).contains(&marks) && text[marks..].starts_with(' ');
        let mut skip = if heading { marks + 1 } else { 0 };
        let mut spans: Vec<Span> = Vec::new();
        for piece in line.tagged_strings() {
            let shown: &str = if skip > 0 {
                let cut = piece.s.char_indices().nth(skip).map_or(piece.s.len(), |(at, _)| at);
                skip -= piece.s[..cut].chars().count();
                &piece.s[cut..]
            } else {
                &piece.s
            };
            if shown.is_empty() {
                continue;
            }
            let mut span = Span { text: shown.to_owned(), ..Default::default() };
            for annotation in &piece.tag {
                match annotation {
                    RichAnnotation::Strong => span.bold = true,
                    RichAnnotation::Emphasis => span.italic = true,
                    RichAnnotation::Code | RichAnnotation::Preformat(_) => span.code = true,
                    RichAnnotation::Strikeout => span.strike = true,
                    RichAnnotation::Link(target) => span.link = safe_link(target),
                    _ => {}
                }
            }
            push_span(&mut spans, span);
        }
        out.push(Line { heading, quote: text.trim_start().starts_with('>'), spans });
    }
    out.lines
}

pub fn simplified_from_text(text: &str) -> Vec<Line> {
    let mut out = Lines::default();
    for line in text.trim_end().lines() {
        let line = line.trim_end_matches('\r');
        if line.trim().is_empty() {
            out.gap();
            continue;
        }
        let mut spans = Vec::new();
        linkify(&mut spans, line);
        out.push(Line { heading: false, quote: line.trim_start().starts_with('>'), spans });
    }
    out.lines
}

/// Joins a span onto the one before when they look the same, so a paragraph isn't a hundred pieces.
fn push_span(spans: &mut Vec<Span>, span: Span) {
    let look = |span: &Span| (span.bold, span.italic, span.code, span.strike, span.link.clone());
    if let Some(last) = spans.last_mut()
        && look(last) == look(&span)
    {
        last.text.push_str(&span.text);
        return;
    }
    spans.push(span);
}

/// Plain text with its web addresses made into links.
fn linkify(spans: &mut Vec<Span>, line: &str) {
    let plain = |text: &str| Span { text: text.to_owned(), ..Default::default() };
    let mut rest = line;
    while let Some(start) = find_url(rest) {
        if start > 0 {
            push_span(spans, plain(&rest[..start]));
        }
        let tail = &rest[start..];
        let end = tail.find(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"')).unwrap_or(tail.len());
        let url = tail[..end].trim_end_matches(['.', ',', ')', ';', ':', '!', '?', '\'']);
        let target = if url.starts_with("www.") { format!("https://{url}") } else { url.to_owned() };
        spans.push(Span { text: url.to_owned(), link: Some(target), ..Default::default() });
        rest = &tail[url.len()..];
    }
    if !rest.is_empty() {
        push_span(spans, plain(rest));
    }
}

fn find_url(text: &str) -> Option<usize> {
    ["https://", "http://", "www."].iter().filter_map(|prefix| text.find(prefix)).min()
}

/// A link worth following: the web or an address to write to. Anything else (`javascript:`, `file:`,
/// `data:`) is shown as plain text.
pub fn safe_link(target: &str) -> Option<String> {
    let target = target.trim();
    let lower = target.to_ascii_lowercase();
    ["https://", "http://", "mailto:"].iter().any(|scheme| lower.starts_with(scheme)).then(|| target.to_owned())
}

// ---------- the original view ----------

/// How many remote images of one message are offered for loading.
const MAX_REMOTE_IMAGES: usize = 80;
/// What stands in for a remote image until it's loaded: `vbimg:` and its number in `remote_images`.
pub const IMAGE_TOKEN: &str = "vbimg:";

/// The page's own rules: nothing may load or run, whatever the cleaning below let through. A frame made
/// from `srcdoc` obeys this on top of the app's own policy.
const PAGE_POLICY: &str = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";
/// Most mail is designed for dark text on a white page.
const PAGE_STYLE: &str = "html{background:#fff;color:#1f2328;font:14px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif}\
    body{margin:16px;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}\
    a{color:#0969da;text-decoration:underline;cursor:default}a[data-href]{cursor:pointer}blockquote{margin:0 0 0 8px;padding-left:10px;\
    border-left:2px solid #d0d7de;color:#57606a}pre{white-space:pre-wrap}\
    img[src^='vbimg:']{display:inline-block;min-width:24px;min-height:24px;outline:1px dashed #d0d7de;outline-offset:-1px}";

#[derive(Clone, Debug, Default, Serialize)]
pub struct Original {
    /// A whole page for `<iframe sandbox srcdoc>`.
    pub page: String,
    /// The remote images it refers to, in the order of their `vbimg:N` placeholders.
    pub remote_images: Vec<String>,
    /// Every link in it, with its text. The app takes the clicks on them from inside the frame.
    pub links: Vec<PageLink>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PageLink {
    pub text: String,
    pub url: String,
}

/// Cleans a message's HTML for the original view. `inline` holds the images the message carries itself,
/// by content id, which are put straight into the page.
pub fn original(html: &str, inline: &[(String, Vec<u8>)]) -> Original {
    let remote: Arc<Mutex<Vec<String>>> = Arc::default();
    let inline: Vec<(String, String)> =
        inline.iter().filter_map(|(id, bytes)| Some((id.to_ascii_lowercase(), data_url(bytes)?))).collect();
    let cleaned = {
        let remote = remote.clone();
        let mut builder = ammonia::Builder::default();
        builder
            .add_tags(["style", "font"])
            .rm_clean_content_tags(["style"])
            .add_clean_content_tags(["title"])
            .add_generic_attributes([
                "style",
                "class",
                "id",
                "dir",
                "lang",
                "align",
                "valign",
                "bgcolor",
                "color",
                "face",
                "size",
                "width",
                "height",
                "border",
                "cellpadding",
                "cellspacing",
                "colspan",
                "rowspan",
                "role",
            ])
            .add_tag_attributes("img", ["alt", "src"])
            .add_url_schemes(["http", "https", "mailto", "cid", "data", "vbimg"])
            .url_relative(ammonia::UrlRelative::PassThrough)
            .link_rel(None)
            .attribute_filter(move |element, attribute, value| match (element, attribute) {
                ("a", "href") => safe_link(value).map(Cow::Owned),
                ("img", "src") => image_source(value, &inline, &remote).map(Cow::Owned),
                // Nothing else may point anywhere.
                (_, "href" | "src" | "cite" | "background" | "poster" | "action" | "longdesc" | "usemap") => None,
                ("style", _) => None,
                (_, "style") => Some(Cow::Owned(quiet_css(value))),
                _ => Some(Cow::Borrowed(value)),
            });
        builder.clean(html).to_string()
    };
    let (body, links) = disarm_links(&cleaned);
    let page = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" \
         content=\"{PAGE_POLICY}\"><style>{PAGE_STYLE}</style></head><body>{body}</body></html>"
    );
    let remote_images = std::mem::take(&mut *remote.lock().unwrap_or_else(|poisoned| poisoned.into_inner()));
    Original { page, remote_images, links }
}

/// Where an image may come from: the message itself, or a placeholder for one on the web.
fn image_source(value: &str, inline: &[(String, String)], remote: &Mutex<Vec<String>>) -> Option<String> {
    let value = value.trim();
    let lower = value.to_ascii_lowercase();
    if let Some(id) = lower.strip_prefix("cid:") {
        let id = id.trim_matches(['<', '>']);
        return inline.iter().find(|(cid, _)| cid == id).map(|(_, url)| url.clone());
    }
    if lower.starts_with("data:") {
        let picture = ["data:image/png", "data:image/jpeg", "data:image/gif", "data:image/webp"];
        return picture.iter().any(|kind| lower.starts_with(kind)).then(|| value.to_owned());
    }
    let url = if lower.starts_with("//") {
        format!("https:{value}")
    } else if lower.starts_with("https://") || lower.starts_with("http://") {
        value.to_owned()
    } else {
        return None;
    };
    let mut remote = remote.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let index = match remote.iter().position(|known| *known == url) {
        Some(index) => index,
        None if remote.len() < MAX_REMOTE_IMAGES => {
            remote.push(url);
            remote.len() - 1
        }
        None => return None,
    };
    Some(format!("{IMAGE_TOKEN}{index}"))
}

/// Inline CSS with anything that would fetch taken out. The page's policy blocks those loads as well;
/// this keeps them from being asked for at all.
fn quiet_css(css: &str) -> String {
    css.split(';')
        .filter(|declaration| {
            let lower = declaration.to_ascii_lowercase();
            !(lower.contains("url(") || lower.contains("expression(") || lower.contains("@import"))
        })
        .collect::<Vec<_>>()
        .join(";")
}

/// The bytes as a `data:` address, when they are a picture a browser shows.
pub fn data_url(bytes: &[u8]) -> Option<String> {
    let mime = match bytes {
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [0xff, 0xd8, ..] => "image/jpeg",
        [b'G', b'I', b'F', b'8', ..] => "image/gif",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp",
        _ => return None,
    };
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Fetches one remote image for the original view, with no cookies or referrer, capped at 10 MB, and
/// hands it back as a `data:` address. Addresses on this computer or the local network are refused: a
/// message has no business reaching a router's admin page.
pub fn fetch_image(url: &str) -> anyhow::Result<String> {
    use std::net::{IpAddr, ToSocketAddrs};

    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"));
    let authority = rest.and_then(|rest| rest.split(['/', '?', '#']).next()).unwrap_or_default();
    let host = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
    let port = if url.starts_with("https://") { 443 } else { 80 };
    let with_port = match host {
        bracketed if bracketed.ends_with(']') => format!("{bracketed}:{port}"),
        plain if !plain.contains(':') => format!("{plain}:{port}"),
        with_port => with_port.to_owned(),
    };
    let addresses: Vec<IpAddr> =
        with_port.to_socket_addrs().map(|found| found.map(|address| address.ip()).collect()).unwrap_or_default();
    let local_v4 = |ip: &std::net::Ipv4Addr| {
        ip.is_loopback() || ip.is_private() || ip.is_link_local() || ip.is_unspecified() || ip.is_broadcast()
    };
    let local = |ip: &IpAddr| match ip {
        IpAddr::V4(ip) => local_v4(ip),
        IpAddr::V6(ip) => match ip.to_ipv4_mapped() {
            Some(mapped) => local_v4(&mapped),
            // Loopback, unspecified, unique local (fc00::/7) and link-local (fe80::/10).
            None => {
                let first = ip.segments()[0];
                ip.is_loopback() || ip.is_unspecified() || first & 0xfe00 == 0xfc00 || first & 0xffc0 == 0xfe80
            }
        },
    };
    if addresses.is_empty() || addresses.iter().any(local) {
        anyhow::bail!("that image isn't on the public internet");
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(20)))
        .max_redirects(4)
        .build()
        .into();
    let mut response = agent.get(url).call().map_err(|_| anyhow::anyhow!("the image couldn't be fetched"))?;
    let bytes = response
        .body_mut()
        .with_config()
        .limit(10 << 20)
        .read_to_vec()
        .map_err(|_| anyhow::anyhow!("the image is too large or didn't finish downloading"))?;
    data_url(&bytes).ok_or_else(|| anyhow::anyhow!("that address didn't send a picture"))
}

/// Walks the cleaned HTML and takes the `href` off every link, leaving its target as the tooltip and in
/// `data-href`, so a click can't take the frame to another page: the app reads `data-href` and opens it
/// itself. Returns the new HTML and the links it found.
///
/// The input is what the cleaner wrote out, so every attribute is `name="value"` with `"` escaped inside,
/// and `<` only starts a tag except inside `<style>`.
fn disarm_links(html: &str) -> (String, Vec<PageLink>) {
    let mut out = String::with_capacity(html.len() + 256);
    let mut links: Vec<PageLink> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    // The link being read: its target and the text inside it so far.
    let mut open: Option<(String, String)> = None;
    let mut rest = html;
    while let Some(at) = rest.find('<') {
        let text = &rest[..at];
        if let Some((_, inside)) = &mut open {
            inside.push_str(text);
        }
        out.push_str(text);
        let Some(end) = tag_end(&rest[at..]) else { break };
        let tag = &rest[at..at + end];
        rest = &rest[at + end..];
        let name = tag[1..].trim_start_matches('/').split(|c: char| !c.is_ascii_alphanumeric()).next().unwrap_or("");
        match (name, tag.starts_with("</")) {
            ("a", false) => {
                let (rewritten, target) = without_href(tag);
                out.push_str(&rewritten);
                open = target.map(|target| (target, String::new()));
            }
            ("a", true) => {
                out.push_str(tag);
                if let Some((url, inside)) = open.take()
                    && seen.insert(url.clone())
                {
                    let text = unescape(&inside).split_whitespace().collect::<Vec<_>>().join(" ");
                    links.push(PageLink { text, url });
                }
            }
            ("style", false) => {
                out.push_str(tag);
                let close = rest.to_ascii_lowercase().find("</style").unwrap_or(rest.len());
                out.push_str(&rest[..close]);
                rest = &rest[close..];
            }
            _ => out.push_str(tag),
        }
    }
    out.push_str(rest);
    (out, links)
}

/// How long the tag at the start of `text` is, to just past its `>`, skipping any inside a quoted value.
fn tag_end(text: &str) -> Option<usize> {
    let mut quoted = false;
    for (at, byte) in text.bytes().enumerate() {
        match byte {
            b'"' => quoted = !quoted,
            b'>' if !quoted => return Some(at + 1),
            _ => {}
        }
    }
    None
}

/// An opening `<a …>` tag with its `href` turned into `data-href` and `title`, and the target it had.
fn without_href(tag: &str) -> (String, Option<String>) {
    let mut out = String::from("<a");
    let mut target = None;
    let mut rest = tag[2..].trim_end_matches('>').trim_end_matches('/');
    loop {
        rest = rest.trim_start();
        if rest.is_empty() {
            break;
        }
        let name_end = rest.find(['=', ' ']).unwrap_or(rest.len());
        let name = &rest[..name_end];
        rest = &rest[name_end..];
        let value = match rest.strip_prefix("=\"") {
            Some(after) => {
                let close = after.find('"').unwrap_or(after.len());
                rest = after.get(close + 1..).unwrap_or("");
                Some(&after[..close])
            }
            None => None,
        };
        match (name, value) {
            ("href", Some(value)) => {
                out.push_str(&format!(" data-href=\"{value}\" title=\"{value}\""));
                target = Some(unescape(value));
            }
            ("title" | "target" | "data-href", _) => {}
            (name, Some(value)) => out.push_str(&format!(" {name}=\"{value}\"")),
            (name, None) => out.push_str(&format!(" {name}")),
        }
    }
    out.push('>');
    (out, target)
}

fn unescape(text: &str) -> String {
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text_of(lines: &[Line]) -> String {
        lines.iter().map(Line::text).collect::<Vec<_>>().join("\n")
    }

    #[test]
    fn links_in_plain_text_are_found() {
        let lines = simplified_from_text("Try https://example.com/menu today.\n\n\n> quoted www.x.com");
        assert_eq!(lines.len(), 3, "one gap between the two lines");
        assert_eq!(lines[0].spans[1].link.as_deref(), Some("https://example.com/menu"));
        assert_eq!(lines[0].spans[2].text, " today.");
        assert!(lines[1].spans.is_empty());
        assert!(lines[2].quote);
        assert_eq!(lines[2].spans[1].link.as_deref(), Some("https://www.x.com"));
    }

    #[test]
    fn html_links_and_bold() {
        let lines = simplified_from_html(
            "<p>We shipped <b>rules</b>. <a href='https://linear.app/changelog'>Read more</a> \
             <a href='javascript:alert(1)'>or not</a></p>",
        );
        let spans: Vec<&Span> = lines.iter().flat_map(|line| &line.spans).collect();
        assert!(spans.iter().any(|span| span.bold && span.text == "rules"), "{spans:?}");
        let link = spans.iter().find(|span| span.text == "Read more").expect("the link");
        assert_eq!(link.link.as_deref(), Some("https://linear.app/changelog"));
        assert!(spans.iter().all(|span| span.link.as_deref().is_none_or(|url| !url.starts_with("javascript"))));
    }

    #[test]
    fn headings_lose_their_markdown_marks() {
        let lines = simplified_from_html("<h2>Autumn sale</h2><p>Hi</p><h3><b>Bold</b> heading</h3>");
        assert!(lines[0].heading && lines[0].text() == "Autumn sale", "{lines:?}");
        let text = text_of(&lines);
        assert!(text.contains("Bold heading") && !text.contains('#'), "{text:?}");
    }

    const NEWSLETTER: &str = "<html><head><title>Hidden title</title><style>.x{color:red}</style>\
        <script>alert(1)</script></head><body onload='steal()'><p onclick='x()'>Hello</p>\
        <a href='https://x.com/go?a=1&amp;b=2' target='_blank' style='color:#fff;background:url(https://t.x.com/p.gif)'>\
        <img src='https://x.com/hero.png'> Go <b>now</b></a><a href='javascript:alert(1)'>bad</a>\
        <img src='cid:logo@x' alt='Logo'><img src='//cdn.x.com/a.png'><img src='https://x.com/hero.png'>\
        <iframe src='https://evil.example'></iframe><form action='https://evil.example'><input name=q></form>\
        <object data='x.swf'></object><link rel=stylesheet href='https://x.com/s.css'></body></html>";

    #[test]
    fn simplified_view_never_places_images() {
        let lines = simplified_from_html(NEWSLETTER);
        let text = text_of(&lines);
        assert!(text.contains("Hello") && !text.contains("hero.png"), "{text}");
    }

    #[test]
    fn original_view_runs_and_loads_nothing() {
        let png = [0x89, b'P', b'N', b'G', 1, 2, 3];
        let page = original(NEWSLETTER, &[("logo@x".into(), png.to_vec())]);
        let html = &page.page;
        for banned in [
            "<script",
            "alert(1)",
            "onload",
            "onclick",
            "steal",
            "<iframe ",
            "<form",
            "<input",
            "<object",
            "<link",
            "javascript:",
            "evil.example",
            "Hidden title",
            "url(",
            " href=",
            "target=",
        ] {
            assert!(!html[html.find("<body>").unwrap()..].contains(banned), "{banned} survived in {html}");
        }
        assert!(html.contains("Content-Security-Policy") && html.contains("default-src 'none'"));
        assert!(html.contains(".x{color:red}"), "the sender's stylesheet is kept: {html}");
        assert_eq!(page.remote_images, ["https://x.com/hero.png", "https://cdn.x.com/a.png"]);
        assert_eq!(html.matches("src=\"vbimg:0\"").count(), 2, "{html}");
        assert!(html.contains("src=\"vbimg:1\""));
        assert!(html.contains("src=\"data:image/png;base64,"), "the message's own image is placed: {html}");
        assert!(!html.contains("https://x.com/hero.png"), "no remote address is left to load");
    }

    #[test]
    fn original_view_links_only_show_where_they_go() {
        let page = original(NEWSLETTER, &[]);
        assert!(
            page.page.contains("data-href=\"https://x.com/go?a=1&amp;b=2\" title=\"https://x.com/go?a=1&amp;b=2\""),
            "{}",
            page.page
        );
        assert_eq!(page.links, [PageLink { text: "Go now".into(), url: "https://x.com/go?a=1&b=2".into() }]);
    }

    #[test]
    fn a_quoted_angle_bracket_does_not_end_a_tag() {
        let (html, links) = disarm_links("<p class=\"a>b\"><a class=\"x>y\" href=\"https://x.com/\">Hi</a></p>");
        assert_eq!(
            html,
            "<p class=\"a>b\"><a class=\"x>y\" data-href=\"https://x.com/\" title=\"https://x.com/\">Hi</a></p>"
        );
        assert_eq!(links.len(), 1);
    }

    #[test]
    fn images_on_this_computer_or_network_are_never_fetched() {
        for url in
            ["http://127.0.0.1:9/x.png", "http://localhost/x.png", "https://192.168.1.1/a.gif", "http://[::1]/a.png"]
        {
            let err = fetch_image(url).unwrap_err().to_string();
            assert!(err.contains("public internet"), "{url}: {err}");
        }
    }

    #[test]
    fn only_pictures_become_data_addresses() {
        assert!(data_url(&[0xff, 0xd8, 0xff]).unwrap().starts_with("data:image/jpeg;base64,"));
        assert!(data_url(b"<svg onload=alert(1)>").is_none());
        assert!(data_url(b"<html>").is_none());
    }
}
