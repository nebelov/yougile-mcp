import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { yougileRequest, okJson, err } from "../services/api.js";

export function registerDepartmentTools(server: McpServer) {
  server.tool(
    "yougile_list_departments",
    "List all departments in the company.",
    {
      limit: z.number().int().min(1).max(1000).default(50).describe("Max results"),
      offset: z.number().int().min(0).default(0).describe("Pagination offset"),
      title: z.string().optional().describe("Filter by title"),
      parentId: z.string().optional().describe("Only children of this department"),
      includeDeleted: z.boolean().optional().describe("Also return soft-deleted objects"),
    },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (params) => {
      try {
        const qp: Record<string, string | number | boolean> = { limit: params.limit, offset: params.offset };
        if (params.title) qp.title = params.title;
        if (params.parentId) qp.parentId = params.parentId;
        if (params.includeDeleted !== undefined) qp.includeDeleted = params.includeDeleted;
        const data = await yougileRequest<unknown>("GET", "departments", undefined, qp);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_get_department",
    "Get details of a specific department.",
    { id: z.string().describe("Department UUID") },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async ({ id }) => {
      try {
        const data = await yougileRequest<unknown>("GET", `departments/${id}`);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_create_department",
    "Create a new department.",
    {
      title: z.string().min(1).describe("Department name"),
      parentId: z.string().optional().describe("Parent department UUID"),
      users: z.record(z.enum(["manager", "member"])).optional().describe("Map of userId -> role (manager|member)"),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (params) => {
      try {
        const data = await yougileRequest<unknown>("POST", "departments", params as Record<string, unknown>);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_update_department",
    "Update a department (title, users, or soft-delete).",
    {
      id: z.string().describe("Department UUID"),
      title: z.string().optional().describe("New name"),
      parentId: z.string().optional().describe("New parent department UUID"),
      users: z.record(z.enum(["manager", "member", "-", ""])).optional().describe("userId -> role (manager|member); '-' or '' removes the user"),
      deleted: z.boolean().optional().describe("true to soft-delete"),
    },
    { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async ({ id, ...body }) => {
      try {
        const data = await yougileRequest<unknown>("PUT", `departments/${id}`, body as Record<string, unknown>);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );
}
