import type { IntegrationExposedPorts, ProtocolName } from "@miravo/shared";
import { errorResponse } from "../admin-responses.ts";
import type { AdminRouteContext, RouteInput } from "../admin-router.ts";

async function handleCatalogModels(_input: RouteInput, ctx: AdminRouteContext) {
  return ctx.getCatalogModels ? await ctx.getCatalogModels() : [];
}

async function handleCatalogModelLeDt(input: RouteInput, ctx: AdminRouteContext) {
  const { name } = input.params as { name: string };
  if (!ctx.getLeDtJson) {
    return errorResponse("NOT_FOUND", "Not found.", "Model not found.");
  }

  const leDtJson = await ctx.getLeDtJson(name);
  if (!leDtJson) {
    return errorResponse("NOT_FOUND", `Model "${name}" not found.`, "Check the model name.");
  }

  return JSON.parse(leDtJson) as unknown;
}

async function handleCatalogModelYaml(input: RouteInput, ctx: AdminRouteContext) {
  const { name } = input.params as { name: string };
  if (!ctx.getModelYaml) {
    return errorResponse("NOT_FOUND", "Not found.", "Model not found.");
  }

  const yaml = await ctx.getModelYaml(name);
  if (!yaml) {
    return errorResponse("NOT_FOUND", `Model "${name}" not found.`, "Check the model name.");
  }

  return yaml;
}

async function handleCatalogModelDetail(input: RouteInput, ctx: AdminRouteContext) {
  const { name } = input.params as { name: string };
  if (!ctx.getCatalogModelSchema) {
    return errorResponse("NOT_FOUND", "Not found.", "Model not found.");
  }

  const schema = await ctx.getCatalogModelSchema(name);
  if (!schema) {
    return errorResponse("NOT_FOUND", `Model "${name}" not found.`, "Check the model name.");
  }

  return schema;
}

async function handleCatalogTemplateExport(input: RouteInput, ctx: AdminRouteContext) {
  const { id } = input.params as { id: string };
  const { host, protocol, modbusPort, opcuaPort, mqttPort } = input.query as {
    host: string;
    protocol?: ProtocolName | undefined;
    modbusPort?: number | undefined;
    opcuaPort?: number | undefined;
    mqttPort?: number | undefined;
  };

  if (!ctx.getLeExport) {
    return errorResponse("NOT_FOUND", "Not found.", "Template not found.");
  }

  const trimmedHost = host.trim();
  if (!trimmedHost) {
    return errorResponse(
      "INVALID_REQUEST",
      "Missing host query parameter.",
      "Provide ?host=<hostname-or-ip> reachable from Litmus Edge.",
    );
  }

  const exposedPorts: IntegrationExposedPorts = {
    ...(modbusPort !== undefined ? { modbus: modbusPort } : {}),
    ...(opcuaPort !== undefined ? { opcua: opcuaPort } : {}),
    ...(mqttPort !== undefined ? { mqtt: mqttPort } : {}),
  };
  const result = await ctx.getLeExport(id, { host: trimmedHost, protocol, exposedPorts });
  if (!result) {
    return errorResponse("NOT_FOUND", `Template "${id}" not found.`, "Check the template ID.");
  }

  const safeId = id.replace(/[^A-Za-z0-9._-]/g, "_");
  const isJson = ctx.url.pathname.endsWith("/le-template.json");
  return isJson
    ? new Response(result.templateJson, {
        status: 200,
        headers: {
          "content-type": "application/json",
          "content-disposition": `attachment; filename="${safeId}.le-template.json"`,
        },
      })
    : new Response(result.tagsCSV, {
        status: 200,
        headers: {
          "content-type": "text/csv",
          "content-disposition": `attachment; filename="${safeId}-tags.csv"`,
        },
      });
}

async function handleCatalogTemplateYaml(input: RouteInput, ctx: AdminRouteContext) {
  const { id } = input.params as { id: string };
  if (!ctx.getTemplateYaml) {
    return errorResponse("NOT_FOUND", "Not found.", "Template not found.");
  }

  const yaml = await ctx.getTemplateYaml(id);
  if (!yaml) {
    return errorResponse("NOT_FOUND", `Template "${id}" not found.`, "Check the template ID.");
  }

  return yaml;
}

async function handleCatalogTemplateDetail(input: RouteInput, ctx: AdminRouteContext) {
  const { id } = input.params as { id: string };
  if (!ctx.getTemplateDetail) {
    return errorResponse("NOT_FOUND", "Not found.", "Template not found.");
  }

  const detail = await ctx.getTemplateDetail(id);
  if (!detail) {
    return errorResponse("NOT_FOUND", `Template "${id}" not found.`, "Check the template ID.");
  }

  return detail;
}

async function handleCatalogTemplates(_input: RouteInput, ctx: AdminRouteContext) {
  return ctx.getCatalog ? await ctx.getCatalog() : [];
}

export {
  handleCatalogModelDetail,
  handleCatalogModelLeDt,
  handleCatalogModels,
  handleCatalogModelYaml,
  handleCatalogTemplateDetail,
  handleCatalogTemplateExport,
  handleCatalogTemplates,
  handleCatalogTemplateYaml,
};
