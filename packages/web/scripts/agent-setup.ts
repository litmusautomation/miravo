const installReference = new URL("../../../skills/miravo/references/install.md", import.meta.url);
const setupSource = new URL("../src/content/agent-setup.md", import.meta.url);

/** Sections of install.md that stay in the skill and never reach the setup file. */
const SKILL_ONLY_SECTIONS = new Set(["Upgrade"]);

interface Section {
  readonly title: string;
  readonly body: string;
}

function splitSections(markdown: string): { intro: string; sections: Section[] } {
  const intro: string[] = [];
  const sections: { title: string; lines: string[] }[] = [];
  let inFence = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const heading = inFence ? null : /^## (.+)$/.exec(line);
    if (heading?.[1]) sections.push({ title: heading[1].trim(), lines: [] });
    else (sections.at(-1)?.lines ?? intro).push(line);
  }
  return {
    intro: intro.join("\n").trim(),
    sections: sections.map((section) => ({
      title: section.title,
      body: section.lines.join("\n").trim(),
    })),
  };
}

function installSteps(markdown: string): Section[] {
  const steps: Section[] = [];
  for (const section of splitSections(markdown).sections) {
    const numbered = /^(\d+)\. (.+)$/.exec(section.title);
    if (numbered?.[2]) {
      if (Number(numbered[1]) !== steps.length + 1) {
        throw new Error(
          `skills/miravo/references/install.md: step "${section.title}" is out of order. Number its steps 1, 2, 3...`,
        );
      }
      steps.push({ title: numbered[2], body: section.body });
    } else if (!SKILL_ONLY_SECTIONS.has(section.title)) {
      throw new Error(
        `skills/miravo/references/install.md: unexpected section "## ${section.title}". Make it a numbered step or add it to SKILL_ONLY_SECTIONS in packages/web/scripts/agent-setup.ts.`,
      );
    }
  }
  if (steps.length === 0) {
    throw new Error(
      "skills/miravo/references/install.md has no numbered steps. Keep its install steps as '## 1. <title>' headings.",
    );
  }
  return steps;
}

/** Builds `/agent-setup.md`: the skill's install steps, then the first-run steps, numbered as one list. */
export async function buildAgentSetup(): Promise<string> {
  const install = installSteps(await Bun.file(installReference).text());
  const setup = splitSections(await Bun.file(setupSource).text());
  if (setup.sections.length === 0) {
    throw new Error(
      "packages/web/src/content/agent-setup.md has no '## ' steps. Add the first-run steps.",
    );
  }
  const steps = [...install, ...setup.sections];
  const body = steps.map((step, index) => `## ${index + 1}. ${step.title}\n\n${step.body}`);
  return `${[setup.intro, ...body].join("\n\n")}\n`;
}
