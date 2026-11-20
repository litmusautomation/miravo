import type { ModelSchema } from "@miravo/shared";
import { useNavigate } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import { floorHref, hasFloor } from "@/floor/layouts/registry";
import { Section } from "@/floor/ui/asset-panel";
import { Kpi, StatusRow } from "@/floor/ui/status-kit";
import { summarizeTemplateLive } from "@/lib/template-live";
import { useEngineStore } from "@/stores/engine-store";

function TemplateLiveTab({
  templateId,
  assetIds,
  schemas,
}: {
  readonly templateId: string;
  readonly assetIds: readonly string[];
  readonly schemas: ReadonlyMap<string, ModelSchema>;
}) {
  const navigate = useNavigate();
  const floor = hasFloor(templateId);
  const { assets, lines, memberValues } = useEngineStore(
    useShallow((s) => ({ assets: s.assets, lines: s.lines, memberValues: s.memberValues })),
  );
  const live = summarizeTemplateLive({ assetIds, assets, lines, memberValues, schemas });

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="grid grid-cols-3 gap-3 px-4 pt-4 pb-5">
        {live.kpis.map((k) => (
          <Kpi key={k.label} label={k.label} value={k.value} />
        ))}
      </div>
      {live.areas.map((area) => (
        <Section key={area.name} title={area.name} note={`${area.rows.length} assets`}>
          <ul className="-mx-2 flex flex-col">
            {area.rows.map((r) => (
              <StatusRow
                key={r.id}
                tone={r.tone}
                name={r.id}
                note={r.reading ? `${r.state} · ${r.reading}` : r.state}
                onSelect={() =>
                  void navigate(
                    floor
                      ? `${floorHref(templateId)}?asset=${encodeURIComponent(r.id)}`
                      : `/asset/${encodeURIComponent(r.id)}`,
                  )
                }
              />
            ))}
          </ul>
        </Section>
      ))}
    </div>
  );
}

export { TemplateLiveTab };
