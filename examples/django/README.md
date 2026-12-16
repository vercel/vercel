# Django Starter

Deploy your [Django](https://www.djangoproject.com/) project to Vercel with zero configuration.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/vercel/vercel/tree/main/examples/django&template=django)

Visit the [Django documentation](https://docs.djangoproject.com/) to learn more.

## Getting Started

Install the required dependencies:

```bash
python -m venv .venv
source .venv/bin/activate
pip install .
```

Or, if using [uv](https://docs.astral.sh/uv/):

```bash
uv sync
```

## Running Locally

Start the development server at `http://127.0.0.1:8000`:

```bash
python manage.py runserver
# using uv:
uv run python manage.py runserver
```

When you make changes to your project, the server will automatically reload.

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

To view the source code for this template, [visit the example repository](https://github.com/vercel/vercel/tree/main/examples/django).
