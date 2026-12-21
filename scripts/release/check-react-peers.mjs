// A packed UI package must resolve hooks and the renderer from the host's runtime.
import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const UI_PACKAGES = [
  "@work-shape/catalyst-chat-ui",
  "@work-shape/catalyst-ui",
  "@work-shape/catalyst-workflow-ui"
];

export function checkReactPeers(consumer) {
  const host = createRequire(resolve(consumer, "package.json"));
  const installed = (name) => resolve(consumer, "node_modules", name);
  // A deployment names chat-ui alone: pnpm then puts workflow-ui beside it, not in the root.
  const chatUi = realpathSync(installed("@work-shape/catalyst-chat-ui"));
  for (const name of UI_PACKAGES) {
    const path = existsSync(installed(name)) ? installed(name) : resolve(chatUi, "../..", name);
    const ui = createRequire(realpathSync(resolve(path, "package.json")));
    for (const runtime of ["react", "react/jsx-runtime", "react-dom", "react-dom/client"]) {
      if (ui.resolve(runtime) !== host.resolve(runtime)) {
        throw new Error(`${name} resolves a different ${runtime} from its host`);
      }
    }
  }
  console.log("UI peers resolve the host React and React DOM");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkReactPeers(process.argv[2]);
}
