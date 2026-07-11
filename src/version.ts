import { createRequire } from "node:module";

interface PackageMetadata {
  version?: unknown;
}

const packageMetadata = createRequire(import.meta.url)("../package.json") as PackageMetadata;

if (typeof packageMetadata.version !== "string" || packageMetadata.version.length === 0) {
  throw new Error("package.json must contain a non-empty version string.");
}

export const VERSION = packageMetadata.version;
