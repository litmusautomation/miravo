import {
  BuildingIcon,
  DropletIcon,
  FactoryIcon,
  FlaskConicalIcon,
  LayoutTemplateIcon,
  ThermometerSunIcon,
  ZapIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface CatalogTemplateGlyphProps {
  readonly id: string;
  readonly className?: string;
}

function CatalogTemplateGlyph({ id, className }: CatalogTemplateGlyphProps) {
  const c = cn("shrink-0 text-primary", className);
  switch (id) {
    case "smart-factory":
      return <FactoryIcon className={c} aria-hidden />;
    case "water-treatment":
      return <DropletIcon className={c} aria-hidden />;
    case "commercial-building":
      return <BuildingIcon className={c} aria-hidden />;
    case "backup-power":
      return <ZapIcon className={c} aria-hidden />;
    case "district-heating":
      return <ThermometerSunIcon className={c} aria-hidden />;
    case "pharma-cleanroom":
      return <FlaskConicalIcon className={c} aria-hidden />;
    default:
      return <LayoutTemplateIcon className={c} aria-hidden />;
  }
}

export { CatalogTemplateGlyph };
