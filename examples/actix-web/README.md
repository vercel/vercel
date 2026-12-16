# Actix Web Starter

Deploy your [Actix Web](https://actix.rs/) project to Vercel with zero configuration.

Visit the [Actix Web documentation](https://actix.rs/docs/) to learn more.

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

## API Endpoints

- `GET /` - Home page
- `GET /api/data` - Returns sample JSON data
- `GET /api/items/{id}` - Returns a specific item by ID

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

## Why Actix Web?

Actix Web is one of the fastest web frameworks available, known for:

- **Performance**: Consistently ranks at the top of web framework benchmarks
- **Actor Model**: Built on the Actix actor framework for concurrent programming
- **Type Safety**: Full Rust type safety with compile-time guarantees
- **Mature Ecosystem**: Large community and extensive middleware support
