//! The picture on the system clipboard. On Linux, WebKitGTK hands a page an empty file for a picture copied
//! from a web page with "Copy Image", so a note asks for the picture itself here.
//! Elsewhere the page gets the picture with the paste, and this finds nothing.

use serde::Serialize;
use tauri::AppHandle;

#[derive(Serialize)]
pub struct Picture {
    mime: String,
    /// The picture's bytes, in base64.
    data: String,
}

#[tauri::command]
pub async fn clipboard_picture(app: AppHandle) -> Result<Option<Picture>, String> {
    read(app).await
}

#[cfg(target_os = "linux")]
async fn read(app: AppHandle) -> Result<Option<Picture>, String> {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD as BASE64;

    // GTK's clipboard belongs to the window's thread.
    let (send, receive) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || _ = send.send(gtk_picture())).map_err(|error| error.to_string())?;
    let found = tauri::async_runtime::spawn_blocking(move || receive.recv().ok().flatten())
        .await
        .map_err(|error| error.to_string())?;
    Ok(found.map(|(mime, bytes)| Picture { mime, data: BASE64.encode(bytes) }))
}

#[cfg(not(target_os = "linux"))]
async fn read(_app: AppHandle) -> Result<Option<Picture>, String> {
    Ok(None)
}

/// The picture as it was copied, where it's in a kind a note keeps; anything else, as PNG.
#[cfg(target_os = "linux")]
fn gtk_picture() -> Option<(String, Vec<u8>)> {
    use gtk::gdk;

    const KINDS: [&str; 4] = ["image/png", "image/jpeg", "image/webp", "image/gif"];
    let clipboard = gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD);
    let offered: Vec<String> = clipboard.wait_for_targets()?.iter().map(|target| target.name().to_string()).collect();
    if !offered.iter().any(|kind| kind.starts_with("image/")) {
        return None;
    }
    for kind in KINDS.into_iter().filter(|kind| offered.iter().any(|offer| offer == kind)) {
        if let Some(contents) = clipboard.wait_for_contents(&gdk::Atom::intern(kind)) {
            let bytes = contents.data();
            if !bytes.is_empty() {
                return Some((kind.to_owned(), bytes));
            }
        }
    }
    let image = clipboard.wait_for_image()?;
    Some(("image/png".to_owned(), image.save_to_bufferv("png", &[]).ok()?))
}

