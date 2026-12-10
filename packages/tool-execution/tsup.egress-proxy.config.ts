import { defineConfig } from "tsup";

// The egress proxy of boxes with network as one file with nothing to install: the runner image
// carries it as `sandbox-egress-proxy` (docker/vivd-client.Dockerfile, and the deployment kit's
// docker/deployment.Dockerfile, which takes it from the published package; `build` writes it).
// The platform packages it uses are read from source, so none of them needs a build first.
export default defineConfig({
  entry: { "sandbox-egress-proxy": "src/box/egress-proxy/cli.ts" },
  outDir: "dist/egress-proxy",
  format: ["esm"],
  platform: "node",
  target: "node22",
  noExternal: [/.*/],
  splitting: false,
  dts: false,
  clean: true,
  banner: { js: "#!/usr/bin/env node" },
  esbuildOptions(options) {
    options.conditions = ["development"];
  }
});
