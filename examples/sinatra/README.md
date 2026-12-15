# Sinatra Starter

Deploy your [Sinatra](https://sinatrarb.com/) project to Vercel with zero configuration.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?demo-description=Deploy%20Ruby%20Sinatra%20applications%20with%20zero%20configuration.&demo-title=Sinatra%20Boilerplate&demo-url=https%3A%2F%2Fvercel-plus-sinatra.vercel.app%2F&from=templates&project-name=Sinatra%20Boilerplate&repository-name=sinatra-ruby-boilerplate&repository-url=https%3A%2F%2Fgithub.com%2Fvercel%2Fvercel%2Ftree%2Fmain%2Fexamples%2Fsinatra&skippable-integrations=1)

_Live Example: https://vercel-plus-sinatra.vercel.app/_

Visit the [Sinatra documentation](https://sinatrarb.com/) to learn more.

## Getting Started

Install the required dependencies:

```bash
bundle install
```

## Running Locally

Start the development server on http://localhost:9292

```bash
bundle exec rackup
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

To view the source code for this template, [visit the example repository](https://github.com/vercel/vercel/tree/main/examples/sinatra).
