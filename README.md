# create-minahasa

Create a Minahasa.js project with a working HTTP route and scripts for development and production.

[Documentation](https://minahasajs.bintvn.com/) · [npm](https://www.npmjs.com/package/create-minahasa) · [Changelog](./CHANGELOG.md)

[![npm version](https://img.shields.io/npm/v/create-minahasa.svg?style=flat-square)](https://www.npmjs.com/package/create-minahasa)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](./LICENSE)

Public APIs may change between `0.x` releases.

**Unreleased initializer candidate:** The candidate checks and, if needed, installs a global CLI before offering to install project dependencies. Its templates omit the local CLI. If the global CLI is not ready, it offers dependency installation without starting dev. The instructions below describe the released initializer. See the [global CLI migration preview](https://github.com/bintvn/minahasa/blob/main/docs/next/global-cli.md); `npm create minahasa@latest` uses the published package, which may not yet include this workflow.

## Quick Start

With Node.js `>=24.15.0` and npm installed, run this command in the parent directory for your new project.

```sh
npm create minahasa@latest
```

1. **Project name** — Enter a new directory name such as `my-minahasa-app`. Use 1–214 lowercase letters, digits, hyphens, or underscores. Start with a letter or digit. The names `node_modules`, `favicon`, `con`, `prn`, `aux`, `nul`, `com0`–`com9`, and `lpt0`–`lpt9` are reserved. The destination must not already exist.
2. **Choose a template** — Select **TypeScript**, **JavaScript (CommonJS)**, or **JavaScript (ESM)**.
3. **Install dependencies and start the development server?** — Press Enter for **Yes** to run `npm install` followed by `npm run dev` in the new directory.

If you choose **No**, follow the printed steps, replacing `my-minahasa-app` with your project name.

```sh
cd my-minahasa-app
npm install
npm run dev
```

## Check the application

From another terminal, request the root route on the default port.

```sh
curl http://localhost:3000/
```

Each template sets `APP_NAME` in `.env` to your project name. For `my-minahasa-app`, the server returns HTTP 200 with this JSON body.

```json
{ "success": true, "name": "my-minahasa-app", "message": "Hello world!" }
```

## Build and start for production

Stop the development server with Ctrl+C. In the project directory, run both commands.

```sh
npm run build
npm start
```

The CLI builds the application in `.minahasa/`. Repeat the same request to verify the production server.
