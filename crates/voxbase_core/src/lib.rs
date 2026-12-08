//! VoxBase's own data: the issue tracker and the notes. Nothing here knows about the window, so the same
//! code runs under tests and behind the app's commands.

pub mod db;
pub mod issues;
pub mod links;
pub mod note_images;
pub mod notes;
pub mod paths;
pub mod tracker;

pub use db::Db;
