import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { yougileRequest, okJson, err } from "../services/api.js";

export function registerUserTools(server: McpServer) {
  server.tool(
    "yougile_list_users",
    "List all users (employees) in the company. Can filter by email or projectId.",
    {
      limit: z.number().int().min(1).max(1000).default(50).describe("Max results"),
      offset: z.number().int().min(0).default(0).describe("Pagination offset"),
      email: z.string().optional().describe("Filter by email"),
      projectId: z.string().optional().describe("Filter by project UUID"),
    },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (params) => {
      try {
        const qp: Record<string, string | number | boolean> = { limit: params.limit, offset: params.offset };
        if (params.email) qp.email = params.email;
        if (params.projectId) qp.projectId = params.projectId;
        const data = await yougileRequest<unknown>("GET", "users", undefined, qp);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_get_me",
    "Get the user who owns the API key (id, email, name, admin flag, status). Use its id for 'users' maps when creating projects.",
    {},
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async () => {
      try {
        const data = await yougileRequest<unknown>("GET", "users/me");
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_set_my_status",
    "Set your personal status (emoji + text), shown to colleagues in all companies of the account.",
    {
      emoji: z.string().min(1).max(32).describe("Emoji, e.g. 🤧"),
      text: z.string().max(1024).describe("Status text, e.g. Болею"),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (body) => {
      try {
        const data = await yougileRequest<unknown>("PUT", "users/me/custom-status", body);
        return okJson(data ?? "ok");
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_clear_my_status",
    "Clear your personal status in all companies of the account (repeat calls are fine).",
    {},
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async () => {
      try {
        const data = await yougileRequest<unknown>("DELETE", "users/me/custom-status");
        return okJson(data ?? "ok");
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_get_user",
    "Get details of a specific user by ID.",
    { id: z.string().describe("User UUID") },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async ({ id }) => {
      try {
        const data = await yougileRequest<unknown>("GET", `users/${id}`);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_invite_user",
    "Invite a user to the company by email.",
    {
      email: z.string().email().describe("User email to invite"),
      isAdmin: z.boolean().default(false).describe("Grant admin rights"),
      messengerOnly: z.boolean().optional().describe("Invite as messenger-only user"),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async (params) => {
      try {
        const data = await yougileRequest<unknown>("POST", "users", params as Record<string, unknown>);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_update_user",
    "Update a user: admin status and messenger-only mode.",
    {
      id: z.string().describe("User UUID"),
      isAdmin: z.boolean().optional().describe("Grant or revoke admin rights"),
      messengerOnly: z.boolean().optional().describe("Messenger-only mode"),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async ({ id, ...body }) => {
      try {
        const data = await yougileRequest<unknown>("PUT", `users/${id}`, body as Record<string, unknown>);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_delete_user",
    "Remove a user from the company.",
    { id: z.string().describe("User UUID") },
    { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async ({ id }) => {
      try {
        const data = await yougileRequest<unknown>("DELETE", `users/${id}`);
        return okJson(data ?? "Deleted");
      } catch (e) { return err(e); }
    }
  );
}
