type JsonLdPrimitive = boolean | number | string | null;
type JsonLdValue =
  | JsonLdPrimitive
  | readonly JsonLdValue[]
  | { readonly [key: string]: JsonLdValue };

type JsonLdData = {
  readonly [key: string]: JsonLdValue;
};

function stringifyJsonLd(data: JsonLdData): string {
  return JSON.stringify(data).replaceAll("</script>", "<\\/script>");
}

export function JsonLd({ data }: { data: JsonLdData }) {
  return (
    <script
      type="application/ld+json"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD requires inline JSON; stringify escapes script terminators.
      dangerouslySetInnerHTML={{ __html: stringifyJsonLd(data) }}
    />
  );
}
