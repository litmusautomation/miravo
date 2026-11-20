import { renderHomeOgImage } from "@/lib/routes/home-og";

export const dynamic = "force-static";
export const revalidate = false;

export function GET() {
  return renderHomeOgImage("en");
}
