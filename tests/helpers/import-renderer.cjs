const { existsSync } = require("node:fs");
const { registerHooks } = require("node:module");
const { resolve, sep } = require("node:path");
const { pathToFileURL } = require("node:url");

const rendererRoot = pathToFileURL(resolve(__dirname, "../../src/renderer") + sep);

async function importRendererModule(file) {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(rendererRoot.href) && specifier.startsWith(".")) {
        const candidate = new URL(specifier + ".ts", context.parentURL);
        if (existsSync(candidate)) return next(candidate.href, context);
      }
      return next(specifier, context);
    }
  });
  try {
    return await import(new URL(file, rendererRoot).href);
  } finally {
    hook.deregister();
  }
}

module.exports = { importRendererModule };
