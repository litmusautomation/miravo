export function formatDocsPageTitle(title: string): string {
  const match = title.match(/^(\S+\s+)(\S)(.*)$/u);

  if (!match) {
    return title;
  }

  const prefix = match[1] ?? "";
  const secondWordFirstChar = match[2];
  const suffix = match[3] ?? "";

  if (!secondWordFirstChar) {
    return title;
  }

  return `${prefix}${secondWordFirstChar.toLocaleUpperCase()}${suffix}`;
}
