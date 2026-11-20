import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { generateAdminOpenApiDocument } from "../src/admin/openapi-registry.ts";

const outputDir = resolve(import.meta.dir, "../../../docs/api");
const outputPath = resolve(outputDir, "openapi.json");

mkdirSync(outputDir, { recursive: true });

const document = generateAdminOpenApiDocument();

await Bun.write(outputPath, `${JSON.stringify(document, null, 2)}\n`);
