//! An HTTP server that compiles only once the install command generated its
//! path dependency, and that reports whether the configured build command
//! built it.
use std::env;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;

fn main() {
    let port = env::var("PORT").expect("PORT must be set");
    let listener = TcpListener::bind(format!("0.0.0.0:{port}")).expect("failed to bind");
    let body = format!(
        "{}, built by {}\n",
        installed::INSTALLED,
        option_env!("BUILT_BY").unwrap_or("cargo build")
    );
    for mut stream in listener.incoming().flatten() {
        let mut line = String::new();
        let mut reader = BufReader::new(&stream);
        while reader.read_line(&mut line).map(|n| n > 2).unwrap_or(false) {
            line.clear();
        }
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }
}
