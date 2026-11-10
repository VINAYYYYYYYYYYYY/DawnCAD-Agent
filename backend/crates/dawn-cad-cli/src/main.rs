//! The `dawn-cad-agent` binary: `python -m dawn_cad_agent.cli`'s native counterpart.

use std::io;

fn main() {
    let mut stdout = io::stdout();
    let mut stderr = io::stderr();
    let code = dawn_cad_cli::main(None, None, None, &mut stdout, &mut stderr);
    std::process::exit(code);
}
