// Bundles the program inside downloaded tools, so each one is a single file that works offline.
import { build } from "esbuild";
await build({ entryPoints: ["src/offline/tool.ts"], outfile: "public/offline-tool.js", bundle: true, minify: true, platform: "browser", format: "iife", target: "es2022", charset: "ascii", logLevel: "warning", legalComments: "none" });
