import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { yougileRequest, okJson, err, pagedJson } from "../services/api.js";

const chatUsers = z.record(z.object({ notified: z.boolean() }).passthrough()).describe("userId -> { notified }. On update the list is replaced entirely: users missing from it leave the chat");
const chatRoles = z.record(z.enum(["owner", "admin", "user"])).describe("userId -> role: owner | admin | user");
const chatRoleConfig = z.record(z.object({
  editProperties: z.boolean().optional(),
  editAdmins: z.boolean().optional(),
  editUsers: z.boolean().optional(),
  sendMessages: z.boolean().optional(),
  removeMessages: z.boolean().optional(),
}).passthrough()).describe("role -> permissions, e.g. { admin: {editProperties: true, editAdmins: true, editUsers: true, sendMessages: true, removeMessages: true}, user: {...} }");

export function registerChatTools(server: McpServer) {
  server.tool(
    "yougile_list_messages",
    "Get messages from a chat. For task chats, chatId = taskId. Also works for group chats.",
    {
      chatId: z.string().describe("Chat UUID (for task chats, this equals the task UUID)"),
      limit: z.number().int().min(1).max(1000).default(50).describe("Max results"),
      offset: z.number().int().min(0).default(0).describe("Pagination offset"),
      text: z.string().optional().describe("Search by text content"),
      fromUserId: z.string().optional().describe("Filter by author user UUID"),
      since: z.number().optional().describe("Messages after this timestamp (ms)"),
      label: z.string().optional().describe("Filter by quick-link label"),
      includeSystem: z.boolean().optional().describe("Also return system messages (moves, sticker changes)"),
      includeDeleted: z.boolean().optional().describe("Also return deleted messages"),
    },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async ({ chatId, ...params }) => {
      try {
        const qp: Record<string, string | number | boolean> = { limit: params.limit, offset: params.offset };
        if (params.text) qp.text = params.text;
        if (params.fromUserId) qp.fromUserId = params.fromUserId;
        if (params.since) qp.since = params.since;
        if (params.label) qp.label = params.label;
        if (params.includeSystem !== undefined) qp.includeSystem = params.includeSystem;
        if (params.includeDeleted !== undefined) qp.includeDeleted = params.includeDeleted;
        const data = await yougileRequest<unknown>("GET", `chats/${chatId}/messages`, undefined, qp);
        return okJson(data, { hint: "Use a smaller limit, the text/fromUserId/since filters, or get_message for one long message." });
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_send_message",
    "Send a message to a chat. For task chats, chatId = taskId. Also works for group chats.",
    {
      chatId: z.string().describe("Chat UUID (for task chats = task UUID)"),
      text: z.string().min(1).describe("Message text. Mention a user with [!mention:<userId>!] (works only without textHtml): they get notified and subscribed to the task chat"),
      textHtml: z.string().optional().describe("Optional HTML version, stored as is (mentions in it are NOT processed)"),
      label: z.string().optional().describe("Quick-link label for the message"),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async ({ chatId, text, textHtml, label }) => {
      try {
        const body: Record<string, unknown> = { text };
        if (textHtml !== undefined) body.textHtml = textHtml;
        if (label !== undefined) body.label = label;
        const data = await yougileRequest<unknown>("POST", `chats/${chatId}/messages`, body);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_get_message",
    "Get a specific message by ID from a chat. A message bigger than the response limit comes in pages: jsonChunk + jsonPart.nextOffset; call again with pageOffset=nextOffset until null, glue the chunks and parse them as JSON.",
    {
      chatId: z.string().describe("Chat UUID"),
      messageId: z.string().describe("Message ID (timestamp long integer)"),
      pageOffset: z.number().int().min(0).default(0).describe("For a big message: jsonPart.nextOffset of the previous page"),
    },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async ({ chatId, messageId, pageOffset }) => {
      try {
        return pagedJson(await yougileRequest<unknown>("GET", `chats/${chatId}/messages/${messageId}`), pageOffset);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_delete_message",
    "Soft-delete a message. Message text cannot be edited by the API (only label and reaction, see yougile_update_message).",
    {
      chatId: z.string().describe("Chat UUID"),
      messageId: z.string().describe("Message ID (timestamp long integer)"),
    },
    { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async ({ chatId, messageId }) => {
      try {
        const data = await yougileRequest<unknown>("PUT", `chats/${chatId}/messages/${messageId}`, { deleted: true });
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_update_message",
    "Change a message's quick-link label, add your reaction, or delete it. The message text itself cannot be edited.",
    {
      chatId: z.string().describe("Chat UUID (for task chats = task UUID)"),
      messageId: z.string().describe("Message ID (timestamp long integer)"),
      label: z.string().optional().describe("New quick-link label"),
      react: z.array(z.enum(["👍", "👎", "👏", "🙂", "😀", "😕", "🎉", "❤", "🚀", "✔"])).optional().describe("Your reactions on the message as an ARRAY, e.g. [\"👍\"] (a plain string is rejected by the API despite its docs)"),
      deleted: z.boolean().optional().describe("true deletes the message"),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async ({ chatId, messageId, ...body }) => {
      try {
        if (!Object.keys(body).length) return err(new Error("Nothing to change: pass label, react or deleted"));
        const data = await yougileRequest<unknown>("PUT", `chats/${chatId}/messages/${messageId}`, body);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_send_typing",
    "Show other chat members that you are typing in this chat.",
    { chatId: z.string().describe("Chat UUID (for task chats = task UUID)") },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async ({ chatId }) => {
      try {
        const data = await yougileRequest<unknown>("POST", `chats/${chatId}/typing`);
        return okJson(data ?? "ok");
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_list_group_chats",
    "List all group chats in the company.",
    {
      limit: z.number().int().min(1).max(1000).default(50).describe("Max results"),
      offset: z.number().int().min(0).default(0).describe("Pagination offset"),
      title: z.string().optional().describe("Filter by title"),
      includeDeleted: z.boolean().optional().describe("Also return deleted chats"),
    },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (params) => {
      try {
        const qp: Record<string, string | number | boolean> = { limit: params.limit, offset: params.offset };
        if (params.title) qp.title = params.title;
        if (params.includeDeleted !== undefined) qp.includeDeleted = params.includeDeleted;
        const data = await yougileRequest<unknown>("GET", "group-chats", undefined, qp);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_get_group_chat",
    "Get details of a specific group chat.",
    { id: z.string().describe("Group chat UUID") },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async ({ id }) => {
      try {
        const data = await yougileRequest<unknown>("GET", `group-chats/${id}`);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_create_group_chat",
    "Create a group chat. Requires users, userRoleMap and roleConfigMap. Example: users={'<userId>': {notified: true}}, userRoleMap={'<userId>': 'owner'}, roleConfigMap={admin: {editProperties: true, editAdmins: true, editUsers: true, sendMessages: true, removeMessages: true}, user: {editProperties: false, editAdmins: false, editUsers: false, sendMessages: true, removeMessages: false}}.",
    {
      title: z.string().min(1).describe("Chat title"),
      users: chatUsers,
      userRoleMap: chatRoles,
      roleConfigMap: chatRoleConfig,
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (params) => {
      try {
        const data = await yougileRequest<unknown>("POST", "group-chats", params as Record<string, unknown>);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_update_group_chat",
    "Update a group chat (title, users, or soft-delete).",
    {
      id: z.string().describe("Group chat UUID"),
      title: z.string().optional().describe("New title"),
      users: chatUsers.optional(),
      userRoleMap: chatRoles.optional(),
      roleConfigMap: chatRoleConfig.optional(),
      deleted: z.boolean().optional().describe("true to soft-delete"),
    },
    { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async ({ id, ...body }) => {
      try {
        const data = await yougileRequest<unknown>("PUT", `group-chats/${id}`, body as Record<string, unknown>);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );
}
