interface ClipboardWriter {
  writeText: (text: string) => PromiseLike<void> | void;
}

interface ClipboardNavigator {
  clipboard?: ClipboardWriter;
}

interface ClipboardDocument {
  activeElement?: { focus?: () => void } | null;
  body?: {
    appendChild: (node: HTMLTextAreaElement) => void;
    removeChild: (node: HTMLTextAreaElement) => void;
  };
  createElement?: (tagName: string) => HTMLTextAreaElement;
  execCommand?: (command: string) => boolean;
}

interface ClipboardEnv {
  navigator?: ClipboardNavigator;
  document?: ClipboardDocument;
}

function fallbackCopyText(text: string, doc?: ClipboardDocument): boolean {
  if (!doc?.body || !doc.createElement || typeof doc.execCommand !== "function") {
    return false;
  }

  const textarea = doc.createElement("textarea");
  const activeElement = doc.activeElement;

  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.setAttribute("aria-hidden", "true");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";

  doc.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);

  try {
    return doc.execCommand("copy");
  } finally {
    doc.body.removeChild(textarea);
    activeElement?.focus?.();
  }
}

export async function copyTextToClipboard(
  text: string,
  env: ClipboardEnv = globalThis as ClipboardEnv,
): Promise<void> {
  const writeText = env.navigator?.clipboard?.writeText;

  if (writeText) {
    try {
      await writeText(text);
      return;
    } catch {
      if (fallbackCopyText(text, env.document)) {
        return;
      }
      throw new Error("Clipboard write failed");
    }
  }

  if (fallbackCopyText(text, env.document)) {
    return;
  }

  throw new Error("Clipboard API unavailable");
}
