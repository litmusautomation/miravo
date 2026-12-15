import { masthead } from "./masthead.ts";
import { color, datasource, type Page, pages, states, variables, viewLink } from "./model.ts";

interface Option {
  readonly id: string;
  readonly value: unknown;
}

interface Field {
  readonly matcher: { readonly id: "byName"; readonly options: string };
  readonly properties: readonly Option[];
}

const readoutSizes = { station: 16, compact: 18, standard: 26, large: 36 };

interface PanelSpec {
  readonly id: number;
  readonly width: number;
  readonly title: string;
  readonly description: string;
  readonly sql: string;
  readonly unit?: string;
  readonly decimals?: number;
  readonly fields?: readonly Field[];
  readonly links?: readonly Page[];
  readonly height?: number;
  readonly nullText?: string;
  readonly points?: boolean;
  readonly labels?: Record<string, { text: string; color: string; index: number }>;
  readonly legendStats?: string[];
  readonly statFields?: string;
  readonly readout?: keyof typeof readoutSizes;
  readonly transformations?: readonly { id: string; options: Record<string, unknown> }[];
}

type PanelType = "table" | "timeseries" | "stat" | "state-timeline" | "barchart" | "gauge";

const stateOptions = Object.fromEntries(
  Object.entries(states).map(([value, [text, shade]], index) => [
    value,
    { text, color: shade, index },
  ]),
);
const mapping = [{ type: "value", options: stateOptions }];

export function field(name: string, properties: Record<string, unknown>): Field {
  return {
    matcher: { id: "byName", options: name },
    properties: Object.entries(properties).map(([id, value]) => ({ id, value })),
  };
}

export function status(name: string, width?: number) {
  return field(name, {
    mappings: mapping,
    "custom.cellOptions": { type: "color-text" },
    ...(width === undefined ? {} : { "custom.width": width }),
  });
}

export function tone(shade: string) {
  return { mode: "fixed", fixedColor: shade };
}

export function meter(shade: string, width: number) {
  return {
    color: tone(shade),
    min: 0,
    "custom.width": width,
    "custom.cellOptions": { type: "gauge", mode: "basic", valueDisplayMode: "text" },
  };
}

export function panel(type: PanelType, spec: PanelSpec) {
  const { title, description, sql, unit, decimals, links, fields = [], points } = spec;
  const series = type === "timeseries";
  const line =
    series &&
    !points &&
    !fields.some((field) =>
      field.properties.some(({ id, value }) => id === "custom.drawStyle" && value === "bars"),
    );
  const timeline = type === "state-timeline";
  const station = spec.readout === "station";
  const legend = {
    showLegend: true,
    displayMode: "list",
    placement: "bottom",
    calcs: spec.legendStats ?? [],
  };
  const custom = series
    ? {
        drawStyle: "line",
        lineInterpolation: "linear",
        lineWidth: points ? 0 : 2,
        fillOpacity: points ? 0 : 22,
        gradientMode: "opacity",
        showPoints: points ? "always" : "auto",
        pointSize: 4,
        spanNulls: line ? 60 * 60 * 1000 : false,
        insertNulls: false,
        stacking: { mode: "none", group: "A" },
        axisPlacement: "auto",
        scaleDistribution: { type: "linear" },
      }
    : timeline
      ? { spanNulls: false, fillOpacity: 78, lineWidth: 0 }
      : type === "table"
        ? { minWidth: 105, align: "auto" }
        : {};
  const options = (() => {
    switch (type) {
      case "gauge":
        return {
          reduceOptions: { calcs: ["last"], fields: "", values: false },
          orientation: "auto",
          showThresholdLabels: false,
          showThresholdMarkers: false,
        };
      case "stat":
        return {
          reduceOptions: { calcs: ["last"], fields: spec.statFields ?? "", values: false },
          orientation: "auto",
          colorMode: station ? "background" : "value",
          graphMode: "none",
          textMode: "value_and_name",
          justifyMode: "center",
          wideLayout: false,
          ...(spec.readout
            ? { text: { titleSize: 14, valueSize: readoutSizes[spec.readout] } }
            : {}),
        };
      case "table":
        return { showHeader: true, cellHeight: "sm", enablePagination: true };
      case "timeseries":
        return { legend, tooltip: { mode: "multi", sort: "none" } };
      case "state-timeline":
        return {
          legend: { ...legend, showLegend: false },
          rowHeight: 0.7,
          mergeValues: true,
          showValue: "auto",
          tooltip: { mode: "single" },
        };
      case "barchart":
        return {
          legend: { ...legend, showLegend: false },
          orientation: "horizontal",
          showValue: "auto",
          xField: "Reason",
          groupWidth: 0.8,
          barWidth: 0.75,
          tooltip: { mode: "single" },
        };
    }
  })();
  return {
    id: spec.id,
    width: spec.width,
    height: spec.height ?? (type === "stat" ? 4 : 8),
    panel: {
      title,
      description: line
        ? `${description} Lines connect samples up to one hour apart.`
        : description,
      type,
      datasource,
      links: links?.map((target) => viewLink(target)) ?? [],
      maxDataPoints: 241,
      interval: "1s",
      targets: [
        {
          refId: "A",
          datasource,
          editorMode: "code",
          format: series ? "time_series" : "table",
          rawQuery: true,
          rawSql: sql,
        },
      ],
      options,
      transformations: spec.transformations,
      fieldConfig: {
        defaults: {
          unit,
          decimals,
          noValue: spec.nullText ?? "—",
          color: series ? tone(color.measure) : { mode: "thresholds" },
          thresholds: {
            mode: "absolute",
            steps: [{ color: station ? "#324150" : color.measure, value: null }],
          },
          ...(type === "gauge" ? { min: 0, max: 1 } : {}),
          ...(timeline ? { mappings: mapping } : {}),
          ...(spec.labels ? { mappings: [{ type: "value", options: spec.labels }] } : {}),
          custom,
        },
        overrides: fields,
      },
    },
  };
}

export function dashboard(page: Page, lead: string, panels: ReturnType<typeof panel>[]) {
  const [file, uid, title] = pages[page];
  let x = 0;
  const headerHeight = 3;
  let y = headerHeight;
  let rowHeight = 0;
  const ids = new Set([1]);
  const positioned = panels.map(({ id, width, height, panel: item }) => {
    if (x + width > 24) {
      y += rowHeight;
      x = 0;
      rowHeight = 0;
    }
    const gridPos = { x, y, w: width, h: height };
    x += width;
    rowHeight = Math.max(rowHeight, height);
    if (ids.has(id))
      throw new Error(`Duplicate panel ${uid}/${id}. Assign a new ID to ${item.title}.`);
    ids.add(id);
    return { id, gridPos, ...item };
  });
  return {
    file: `${file}.json`,
    model: {
      uid,
      title,
      description: `AcmePrecision Detroit simulation. ${lead}`,
      tags: ["acme", "detroit-simulation"],
      timezone: "utc",
      schemaVersion: 39,
      version: 1,
      editable: false,
      graphTooltip: 1,
      hideControls: false,
      refresh: "30s",
      time: { from: "now-1h", to: "now" },
      timepicker: { refresh_intervals: ["30s", "1m", "5m", "15m"] },
      templating: { list: variables(page) },
      links: (Object.keys(pages) as Page[])
        .filter((target) => target !== page)
        .map((target) => ({
          ...viewLink(target, {}, "dashboard"),
          type: "link",
          includeVars: false,
          keepTime: true,
          targetBlank: false,
          icon: "dashboard",
        })),
      panels: [
        {
          id: 1,
          type: "text",
          transparent: true,
          gridPos: { x: 0, y: 0, w: 24, h: headerHeight },
          options: {
            mode: "html",
            content: masthead(page),
          },
        },
        ...positioned,
      ],
    },
  };
}
