import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import {
  Callout,
  CliCommand,
  CodeFrame,
  Eyebrow,
  Figure,
  GhostWatermark,
  ProtocolBadge,
  Section,
  Step,
  Steps,
  Surface,
  Terminal,
} from "@/components/docs/mdx-primitives";
import { Mermaid } from "@/components/docs/mermaid";
import { TabItem, Tabs } from "@/components/docs/tabs";
import { HeroVideoDialog } from "@/components/ui/hero-video-dialog";

export function getMDXComponents(components?: MDXComponents): MDXComponents {
  return {
    ...defaultMdxComponents,
    Callout,
    CliCommand,
    CodeFrame,
    Eyebrow,
    Figure,
    GhostWatermark,
    HeroVideoDialog,
    Mermaid,
    ProtocolBadge,
    Section,
    Step,
    Steps,
    Surface,
    TabItem,
    Terminal,
    Tabs,
    ...components,
  } as MDXComponents;
}
