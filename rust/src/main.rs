use std::process::ExitCode;

use mergr_rust::{Action, App};

fn main() -> ExitCode {
    let command = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "refresh".to_owned());

    let action = match command.parse::<Action>() {
        Ok(action) => action,
        Err(error) => {
            eprintln!("mergr-rust: {error}");
            return ExitCode::FAILURE;
        }
    };

    match App::from_environment().and_then(|app| app.run(action)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("mergr-rust: {error}");
            ExitCode::FAILURE
        }
    }
}
