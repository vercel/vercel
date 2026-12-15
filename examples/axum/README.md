# Axum Starter

Deploy your [Axum](https://github.com/tokio-rs/axum) project to Vercel with zero configuration.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?demo-description=Deploy%20Rust%20Axum%20applications%20with%20zero%20configuration.&demo-title=Axum%20Boilerplate&demo-url=https%3A%2F%2Fvercel-plus-axum.vercel.app%2F&from=templates&project-name=Axum%20Boilerplate&repository-name=axum-rust-boilerplate&repository-url=https%3A%2F%2Fgithub.com%2Fvercel%2Fvercel%2Ftree%2Fmain%2Fexamples%2Faxum&skippable-integrations=1)

_Live Example: https://vercel-plus-rust.vercel.app/_

Visit the [Axum documentation](https://docs.rs/axum/latest/axum/) to learn more.

## Getting Started

Make sure you have Rust installed. If not, install it from [rustup.rs](https://rustup.rs/).

Build the project:

```bash
cargo build
```

## Running Locally

Start the development server on http://localhost:3000

```bash
cargo run
```

When you make changes to your project, restart the server to see your changes.

## Deploying to Vercel

On macOS or Linux (x64 or arm64), install the standalone [Vercel CLI](https://vercel.com/docs/cli#installing-vercel-cli) with Bash, curl, and tar.

```bash
curl -fsSL https://vercel.com/setup.sh | bash
```

On Windows, use `npm i -g vercel@latest` with Node.js 22 or later instead.

Open a new terminal and deploy your project to production.

```bash
vercel --prod
```

Or `git push` to your repository with our [git integration](https://vercel.com/docs/deployments/git).

To view the source code for this template, [visit the example repository](https://github.com/vercel/vercel/tree/main/examples/axum).
