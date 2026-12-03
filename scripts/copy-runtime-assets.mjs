import { cp, copyFile, mkdir } from "node:fs/promises";

await mkdir("dist/src/skeleton", { recursive: true });
await copyFile("src/skeleton/policies.mjs", "dist/src/skeleton/policies.mjs");
await cp("vendor/app-skeleton", "dist/vendor/app-skeleton", { recursive: true });
