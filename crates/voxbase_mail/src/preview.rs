//! Looking at an attachment without saving it: pictures as they are, PDFs drawn page by page by poppler's
//! `pdftoppm` where it's installed, spreadsheets saved as CSV as a table, and anything that is text as text.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use serde::Serialize;

use crate::html;

const IMAGE_BYTES: usize = 16 << 20;
const TEXT_BYTES: usize = 256 * 1024;
const TABLE_ROWS: usize = 500;
const PDF_PAGES: usize = 8;
const PDF_WIDTH: u32 = 1100;
const RENDER_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Preview {
    Image {
        url: String,
    },
    /// The first pages of a PDF as pictures, and how many pages it has in all.
    Pages {
        urls: Vec<String>,
        total: usize,
    },
    Table {
        rows: Vec<Vec<String>>,
        more: bool,
    },
    Text {
        text: String,
        more: bool,
    },
    /// Nothing to show here; it opens in its own program instead.
    None,
}

fn extension(name: &str) -> String {
    name.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).unwrap_or_default()
}

/// Changes to the environment of the tools previews run: set once by the app, which knows when it runs
/// inside an AppImage whose bundled libraries the system's tools mustn't load.
static TOOL_ENV: std::sync::OnceLock<Vec<(String, Option<String>)>> = std::sync::OnceLock::new();

/// Sets what [`TOOL_ENV`] holds: each variable's value, or `None` to remove it. Only the first call counts.
pub fn set_tool_env(changes: Vec<(String, Option<String>)>) {
    let _ = TOOL_ENV.set(changes);
}

/// A command that never flashes a console window on Windows, with the environment from [`set_tool_env`].
fn tool(name: &str) -> Command {
    let mut command = Command::new(name);
    for (key, value) in TOOL_ENV.get().into_iter().flatten() {
        match value {
            Some(value) => command.env(key, value),
            None => command.env_remove(key),
        };
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

pub fn pdftoppm_installed() -> bool {
    static INSTALLED: OnceLock<bool> = OnceLock::new();
    *INSTALLED.get_or_init(|| {
        tool("pdftoppm").arg("-v").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok()
    })
}

pub fn of(name: &str, mime: &str, bytes: &[u8]) -> Preview {
    let ext = extension(name);
    let mime = mime.to_ascii_lowercase();
    if bytes.len() <= IMAGE_BYTES
        && let Some(url) = html::data_url(bytes)
    {
        return Preview::Image { url };
    }
    if (ext == "pdf" || mime == "application/pdf" || bytes.starts_with(b"%PDF-")) && pdftoppm_installed() {
        return match render_pdf(bytes, PDF_PAGES, PDF_WIDTH) {
            Ok((pages, total)) => {
                Preview::Pages { urls: pages.iter().filter_map(|page| html::data_url(page)).collect(), total }
            }
            Err(err) => {
                log::warn!("couldn't draw {name}: {err:#}");
                Preview::None
            }
        };
    }
    let shown = &bytes[..bytes.len().min(TEXT_BYTES)];
    let cut = bytes.len() > shown.len();
    if shown.contains(&0) {
        return Preview::None;
    }
    let tab = ext == "tsv" || mime == "text/tab-separated-values";
    if tab || ext == "csv" || mime == "text/csv" {
        let (rows, more) = parse_table(&String::from_utf8_lossy(shown), if tab { '\t' } else { ',' }, TABLE_ROWS);
        return Preview::Table { rows, more: more || cut };
    }
    const TEXT: &[&str] = &[
        "txt", "log", "md", "json", "xml", "yaml", "yml", "toml", "ini", "ics", "vcf", "eml", "diff", "patch", "sh",
        "rs", "py", "js", "ts", "css", "sql", "conf",
    ];
    // An HTML attachment is shown as its source: never run, never rendered.
    if mime.starts_with("text/")
        || matches!(mime.as_str(), "application/json" | "application/xml")
        || TEXT.contains(&ext.as_str())
    {
        return Preview::Text { text: String::from_utf8_lossy(shown).into_owned(), more: cut };
    }
    Preview::None
}

/// The first `pages` pages of a PDF as PNGs, `width` pixels wide, and how many pages it has. Drawn by
/// `pdftoppm` from a private temporary copy, which is removed afterwards.
fn render_pdf(bytes: &[u8], pages: usize, width: u32) -> Result<(Vec<Vec<u8>>, usize)> {
    let dir = scratch_dir()?;
    let result = (|| {
        let pdf = dir.join("attachment.pdf");
        std::fs::write(&pdf, bytes)?;
        let mut child = tool("pdftoppm")
            .args(["-png", "-f", "1", "-l", &pages.to_string(), "-scale-to-x", &width.to_string(), "-scale-to-y", "-1"])
            .arg(&pdf)
            .arg(dir.join("page"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .context("couldn't run pdftoppm")?;
        let started = Instant::now();
        while child.try_wait()?.is_none() {
            if started.elapsed() > RENDER_TIMEOUT {
                _ = child.kill();
                _ = child.wait();
                bail!("the PDF took too long to draw");
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)?
            .filter_map(|entry| entry.ok().map(|entry| entry.path()))
            .filter(|path| path.extension().is_some_and(|ext| ext == "png"))
            .collect();
        files.sort();
        let images = files.iter().map(std::fs::read).collect::<std::io::Result<Vec<_>>>()?;
        if images.is_empty() {
            bail!("pdftoppm couldn't read the PDF");
        }
        let total = page_count(&pdf).unwrap_or(images.len()).max(images.len());
        Ok((images, total))
    })();
    _ = std::fs::remove_dir_all(&dir);
    result
}

fn page_count(pdf: &Path) -> Option<usize> {
    let output = tool("pdfinfo").arg(pdf).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .find_map(|line| line.strip_prefix("Pages:").and_then(|count| count.trim().parse().ok()))
}

/// A new folder for one PDF at a time: in the session's runtime folder where there is one, which is
/// private and cleared at logout, or the temporary folder. On Unix only the user can read it.
fn scratch_dir() -> Result<PathBuf> {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let base = dirs::runtime_dir().unwrap_or_else(std::env::temp_dir);
    let count = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = base.join(format!("voxbase-mail-preview-{}-{count}", std::process::id()));
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    // Not recursive, so this fails rather than reuse a folder someone else made.
    builder.create(&dir).context("couldn't make a folder to draw the PDF in")?;
    Ok(dir)
}

/// CSV or TSV split into rows of cells, following quotes, up to `limit` rows; and whether there were more.
fn parse_table(text: &str, delimiter: char, limit: usize) -> (Vec<Vec<String>>, bool) {
    let (mut rows, mut row, mut cell) = (Vec::new(), Vec::new(), String::new());
    let (mut quoted, mut chars) = (false, text.chars().peekable());
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                cell.push('"');
                chars.next();
            }
            '"' if quoted => quoted = false,
            '"' if cell.is_empty() => quoted = true,
            '\r' if !quoted => {}
            '\n' if !quoted => {
                row.push(std::mem::take(&mut cell));
                rows.push(std::mem::take(&mut row));
                if rows.len() == limit {
                    return (rows, chars.any(|c| !c.is_whitespace()));
                }
            }
            c if c == delimiter && !quoted => row.push(std::mem::take(&mut cell)),
            c => cell.push(c),
        }
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(cell);
        rows.push(row);
    }
    (rows, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_a_preview_by_type() {
        assert!(matches!(
            of("photo.bin", "application/octet-stream", &[0x89, b'P', b'N', b'G', 1]),
            Preview::Image { .. }
        ));
        assert!(
            matches!(of("data.csv", "application/octet-stream", b"a,b\n1,2\n"), Preview::Table { ref rows, more: false } if rows.len() == 2)
        );
        assert!(
            matches!(of("notes", "text/plain", b"hello"), Preview::Text { ref text, more: false } if text == "hello")
        );
        assert!(matches!(of("page.html", "text/html", b"<script>x</script>"), Preview::Text { .. }), "shown as source");
        assert!(matches!(of("archive.zip", "application/zip", b"PK\x03\x04\0\0"), Preview::None));
        assert!(matches!(of("odd.txt", "text/plain", b"a\0b"), Preview::None), "binary, whatever its name says");
    }

    #[test]
    fn reads_csv_with_quotes() {
        let text = "Name,Note,Amount\r\n\"Shah, Priya\",\"Said \"\"hi\"\"\nthen left\",12.50\r\nTom,,3\n";
        let (rows, more) = parse_table(text, ',', 100);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1], ["Shah, Priya", "Said \"hi\"\nthen left", "12.50"]);
        assert_eq!(rows[2], ["Tom", "", "3"]);
        assert!(!more);
        let (rows, more) = parse_table("a\nb\nc\n", ',', 2);
        assert_eq!((rows.len(), more), (2, true));
        assert_eq!(parse_table("a\tb", '\t', 10).0, [["a", "b"]]);
    }

    /// Draws a one-page PDF made here, when poppler is installed.
    #[test]
    fn draws_a_pdf_when_poppler_is_here() {
        if !pdftoppm_installed() {
            return;
        }
        let pdf = b"%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
        match of("letter.pdf", "application/pdf", pdf) {
            Preview::Pages { urls, total } => {
                assert_eq!((urls.len(), total), (1, 1));
                assert!(urls[0].starts_with("data:image/png;base64,"));
            }
            other => panic!("expected pages, got {other:?}"),
        }
    }
}
