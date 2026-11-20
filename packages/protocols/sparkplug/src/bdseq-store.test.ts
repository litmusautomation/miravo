import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reserveBdSeq } from "./bdseq-store.ts";

test("independent processes reserve distinct counters and identities remain independent", async () => {
  const directory = await mkdtemp(join(tmpdir(), "miravo-bdseq-store-"));
  try {
    const children = Array.from({ length: 8 }, () =>
      Bun.spawn(
        [
          process.execPath,
          "-e",
          `
      import { reserveBdSeq } from ${JSON.stringify(join(import.meta.dir, "bdseq-store.ts"))};
      console.log(reserveBdSeq('G', 'N', ${JSON.stringify(directory)}));
    `,
        ],
        { stdout: "pipe", stderr: "pipe" },
      ),
    );
    const results = await Promise.all(
      children.map(async (child) => {
        const output = await new Response(child.stdout).text();
        expect(await child.exited).toBe(0);
        return Number(output.trim());
      }),
    );
    expect(results.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(reserveBdSeq("G2", "N", directory)).toBe(0);
    expect(reserveBdSeq("G", "N2", directory)).toBe(0);
    expect(reserveBdSeq("G", "N", directory)).toBe(8);
    expect(reserveBdSeq("G2", "N", directory)).toBe(1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 30000);
