export function InlineCodeText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);

  return parts.map((part, index) => {
    const isCode = part.startsWith("`") && part.endsWith("`") && part.length > 2;
    if (!isCode) return part;

    return (
      <code
        className="rounded-[0.25rem] bg-(--miravo-foreground)/8 px-[0.3em] text-[0.92em] text-(--miravo-foreground)"
        // biome-ignore lint/suspicious/noArrayIndexKey: the same command can appear twice in one string
        key={`${index}-${part}`}
      >
        {part.slice(1, -1)}
      </code>
    );
  });
}
