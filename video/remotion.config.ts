import { Config } from "@remotion/cli/config";
import path from "node:path";
import { createRequire } from "node:module";

const here = process.cwd(); // i comandi si lanciano da video/
// webpack non e una dipendenza diretta: si prende quello di @remotion/bundler.
const req = createRequire(path.join(here, "package.json"));
const bundlerReq = createRequire(createRequire(req.resolve("@remotion/cli/package.json")).resolve("@remotion/bundler"));
const webpack = bundlerReq("webpack");
const nm = (p: string) => path.join(here, "node_modules", p);

Config.setVideoImageFormat("jpeg");
Config.setOverwriteOutput(true);

// Il video riusa i componenti reali della PWA (web/src): una sola copia di React, l'alias del pacchetto condiviso
// e import.meta.env vuoto (le variabili Vite non esistono qui).
Config.overrideWebpackConfig((config) => ({
  ...config,
  resolve: {
    ...config.resolve,
    alias: {
      ...(config.resolve?.alias ?? {}),
      react: nm("react"),
      "react-dom": nm("react-dom"),
      "react-router-dom": path.join(here, "../web/node_modules/react-router-dom"),
      "@cecampo/shared": path.join(here, "../packages/shared/src/index.ts"),
    },
  },
  plugins: [...(config.plugins ?? []), new webpack.DefinePlugin({ "import.meta.env": JSON.stringify({}) })],
}));
