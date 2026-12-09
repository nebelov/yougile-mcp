import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { yougileRequest, okJson, err } from "../services/api.js";

export function registerCrmTools(server: McpServer) {
  server.tool(
    "yougile_create_contact_person",
    "Create a contact person in a YouGile CRM project.",
    {
      projectId: z.string().describe("CRM project UUID"),
      title: z.string().min(1).describe("Contact person name"),
      fields: z.object({
        position: z.string().optional(),
        phone: z.string().optional(),
        additionalPhone: z.string().optional(),
        email: z.string().optional(),
        address: z.string().optional(),
      }).optional().describe("Standard contact fields"),
      customFields: z.record(z.unknown()).optional().describe("Project custom fields: fieldId -> value"),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (body) => {
      try {
        const data = await yougileRequest<unknown>("POST", "crm/contact-persons", body as Record<string, unknown>);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_find_crm_contact",
    "Find a CRM contact by the chat ID of an external messenger integration (e.g. Telegram).",
    {
      provider: z.string().describe("External integration provider, e.g. telegram"),
      chatId: z.string().describe("Chat ID in the external messenger"),
    },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async ({ provider, chatId }) => {
      try {
        const data = await yougileRequest<unknown>("GET", "crm/contacts/by-external-id", undefined, { provider, chatId });
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );
}
