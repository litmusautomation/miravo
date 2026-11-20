import { describe, expect, mock, test } from "bun:test";
import { copyTextToClipboard } from "../src/lib/clipboard.ts";

describe("copyTextToClipboard", () => {
  test("uses navigator clipboard when available", async () => {
    const writeText = mock(() => Promise.resolve());

    await copyTextToClipboard("alpha", {
      navigator: { clipboard: { writeText } },
    });

    expect(writeText).toHaveBeenCalledWith("alpha");
  });

  test("falls back to document execCommand when clipboard API is unavailable", async () => {
    const appendChild = mock(() => {});
    const removeChild = mock(() => {});
    const execCommand = mock((command: string) => command === "copy");
    const focus = mock(() => {});
    const select = mock(() => {});
    const setSelectionRange = mock(() => {});
    const setAttribute = mock(() => {});

    const textarea = {
      value: "",
      style: {
        position: "",
        top: "",
        left: "",
        opacity: "",
      },
      focus,
      select,
      setSelectionRange,
      setAttribute,
    } as unknown as HTMLTextAreaElement;

    await copyTextToClipboard("beta", {
      document: {
        activeElement: { focus: mock(() => {}) },
        body: { appendChild, removeChild },
        createElement: mock(() => textarea),
        execCommand,
      },
    });

    expect(appendChild).toHaveBeenCalledWith(textarea);
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(removeChild).toHaveBeenCalledWith(textarea);
    expect(textarea.value).toBe("beta");
    expect(select).toHaveBeenCalled();
    expect(setSelectionRange).toHaveBeenCalledWith(0, 4);
  });

  test("throws when both clipboard API and fallback fail", async () => {
    await expect(copyTextToClipboard("gamma")).rejects.toThrow("Clipboard API unavailable");
  });
});
