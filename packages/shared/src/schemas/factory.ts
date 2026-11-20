import { z } from "zod";

const FactoryNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);

const GENERATED_FACTORY_NAME = /^miravo-[a-f0-9]{12}$/;

/** True for the name `miravo start` generates when no `--name` or `MIRAVO_NAME` is given. */
function isGeneratedFactoryName(name: string): boolean {
  return GENERATED_FACTORY_NAME.test(name);
}

export { FactoryNameSchema, isGeneratedFactoryName };
