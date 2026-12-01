// Keeps a console window from opening alongside VoxBase on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    voxbase_app::run()
}
