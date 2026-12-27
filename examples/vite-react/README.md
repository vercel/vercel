# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

While this project uses React, Vite supports many popular JS frameworks. [See all the supported frameworks](https://vitejs.dev/guide/#scaffolding-your-first-vite-project).

## Run a Vercel Function locally

From this example's directory, install dependencies and start the [Vercel CLI](https://vercel.com/download) development server with these commands.

```sh
npm install
vercel dev
```

Follow the prompts to link the project if needed. Open the local URL printed by the CLI and append `/api/hello`. The [function](./api/hello.ts) returns the following JSON for a GET request.

```json
{ "message": "Hello from a Vercel Function!" }
```

You can also call the function from the React app using a relative URL. Open the browser console on the local page and run this snippet.

```js
const response = await fetch('/api/hello')
console.log(await response.json())
```

Use `npm run dev` for frontend-only development. It starts Vite on its own and does not serve the function.

## Deploy Your Own

Deploy your own Vite project with Vercel.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/vercel/vercel/tree/main/examples/vite-react&template=vite-react)

_Live Example: https://vite-react-example.vercel.app_

### Deploying From Your Terminal

You can deploy your new Vite project with a single command from your terminal using [Vercel CLI](https://vercel.com/download):

```shell
$ vercel deploy
```
