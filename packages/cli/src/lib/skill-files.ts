import { readSkillFiles } from "./skill-bundle.macro.ts" with { type: "macro" };

interface SkillFile {
  readonly path: string;
  readonly content: string;
}

/** The `skills/miravo` folder, inlined at bundle time. */
export const SKILL_FILES: readonly SkillFile[] = readSkillFiles();
