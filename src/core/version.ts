import { createRequire } from "node:module";
import { z } from "zod";

const packageJsonSchema = z.object({ bin: z.record(z.string(), z.string()), version: z.string() });
const packageJson = packageJsonSchema.parse(createRequire(import.meta.url)("../../package.json"));

// The npm package name is scoped (@aristanetworks/...); the CLI and MCP server identify as the bin command name.
export const APP_NAME = Object.keys(packageJson.bin)[0] ?? "eos-mcp-server";
export const APP_VERSION = packageJson.version;
