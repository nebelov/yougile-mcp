import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createHash } from "node:crypto";
import { yougileRequest, okJson, err, clipDescription, pagedJson } from "../services/api.js";

const taskColor = z.enum([
  "task-primary", "task-gray", "task-red", "task-pink", "task-yellow",
  "task-green", "task-turquoise", "task-blue", "task-violet",
]).describe("Card color");

const checklists = z.array(z.object({
  title: z.string(),
  items: z.array(z.object({
    title: z.string(),
    isCompleted: z.boolean().default(false),
  })),
}));

const taskStickers = z.record(z.union([z.string(), z.array(z.string())])).describe(
  "Custom stickers: { stickerUUID: value }. Value: state ID (12-char hex); array of state IDs for multi-value stickers; " +
  "free text or a numeric string for free-field stickers; \"-\" detaches the sticker; \"empty\" attaches it without a state"
);

const sha256 = (t: string) => createHash("sha256").update(t).digest("hex");

// Serialize read-modify-write on one task inside this process (YouGile has no conditional PUT).
const taskLocks = new Map<string, Promise<unknown>>();
async function withTaskLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const key = id.trim().toLowerCase(); // one queue per card whatever the letter case
  const prev = taskLocks.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  taskLocks.set(key, run);
  try { return await run; } finally { if (taskLocks.get(key) === run) taskLocks.delete(key); }
}

const taskExtras = {
  timer: z.object({
    seconds: z.number().optional().describe("Timer duration in seconds"),
    running: z.boolean().optional().describe("Start (true) or stop (false) the timer"),
    deleted: z.boolean().optional().describe("true detaches the timer sticker (update only)"),
  }).optional().describe("Countdown timer sticker; on create both seconds and running are required"),
  stopwatch: z.object({
    running: z.boolean().optional().describe("Start (true) or stop (false) the stopwatch"),
    deleted: z.boolean().optional().describe("true detaches the stopwatch sticker (update only)"),
  }).optional().describe("Stopwatch sticker"),
  deal: z.object({
    dealAmount: z.number().nullable().optional().describe("Deal amount, null removes it"),
    contactPersonIds: z.array(z.string()).nullable().optional().describe("CRM contact person IDs, [] unlinks all"),
    organizationId: z.string().nullable().optional().describe("CRM organization ID, null unlinks"),
    customFields: z.record(z.unknown()).optional().describe("CRM custom fields: fieldId -> value"),
  }).optional().describe("CRM deal data (only in CRM projects)"),
  idTaskCommon: z.string().optional().describe("Company-wide task code, e.g. ID-123"),
  idTaskProject: z.string().optional().describe("Project task code, e.g. CODE-123"),
  apiData: z.record(z.unknown()).optional().describe("Free-form data stored for API integrations"),
};

const pick = (o: Record<string, unknown>, fields: string[]) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k === "id" || fields.includes(k)));

export function registerTaskTools(server: McpServer) {
  server.tool(
    "yougile_list_tasks",
    "List tasks with filters. Use columnId to get tasks from a specific column, or assignedTo/stickerId/title for advanced filtering. Uses /task-list read-only endpoint (supports more filters than /tasks).",
    {
      columnId: z.string().optional().describe("Filter by column UUID"),
      assignedTo: z.string().optional().describe("Filter by assigned user IDs (comma-separated)"),
      stickerId: z.string().optional().describe("Filter by sticker UUID"),
      stickerStateId: z.string().optional().describe("Filter by sticker state ID (use with stickerId)"),
      title: z.string().optional().describe("Filter by title substring"),
      includeDeleted: z.boolean().optional().describe("Also return soft-deleted tasks"),
      fields: z.array(z.string()).optional().describe("Return only these task fields (id always included), e.g. [\"title\",\"columnId\",\"timestamp\",\"completed\"]. Use it to read big columns without truncation"),
      descriptionMaxChars: z.number().int().min(0).optional().describe("Cut each description to N chars (marked with descriptionTruncated)"),
      limit: z.number().int().min(1).max(1000).default(50).describe("Max results"),
      offset: z.number().int().min(0).default(0).describe("Pagination offset"),
    },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (params) => {
      try {
        const qp: Record<string, string | number | boolean> = { limit: params.limit, offset: params.offset };
        if (params.columnId) qp.columnId = params.columnId;
        if (params.assignedTo) qp.assignedTo = params.assignedTo;
        if (params.stickerId) qp.stickerId = params.stickerId;
        if (params.stickerStateId) qp.stickerStateId = params.stickerStateId;
        if (params.title) qp.title = params.title;
        if (params.includeDeleted !== undefined) qp.includeDeleted = params.includeDeleted;
        const data = await yougileRequest<{ content: Record<string, unknown>[]; paging: unknown }>("GET", "task-list", undefined, qp);
        let content = data.content;
        if (params.fields?.length) content = content.map((t) => pick(t, params.fields!));
        if (params.descriptionMaxChars !== undefined) content = content.map((t) => clipDescription(t, params.descriptionMaxChars!));
        return okJson({ ...data, content }, { hint: "Use fields=[...], descriptionMaxChars or a smaller limit." });
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_get_task",
    "Get full details of a task: title, description (with descriptionSha256 for yougile_update_task), assigned users, deadline, checklists, stickers, time tracking, etc. If the answer is bigger than the response limit it comes in pages: jsonChunk + jsonPart {offset, totalChars, nextOffset, sha256}. Call again with pageOffset=nextOffset until nextOffset is null, glue all jsonChunk values in order and parse them as JSON. Use fields to get only some fields.",
    {
      id: z.string().describe("Task UUID"),
      fields: z.array(z.string()).optional().describe("Return only these fields besides id, e.g. [\"title\",\"columnId\"]; add \"description\" to get it (with descriptionSha256)"),
      pageOffset: z.number().int().min(0).default(0).describe("For a big answer: jsonPart.nextOffset of the previous page"),
    },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async ({ id, fields, pageOffset }) => {
      try {
        const raw = await yougileRequest<Record<string, unknown>>("GET", `tasks/${id}`);
        const data: Record<string, unknown> = fields?.length ? pick(raw, fields) : { ...raw };
        if (typeof data.description === "string") data.descriptionSha256 = sha256(data.description);
        return pagedJson(data, pageOffset);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_create_task",
    `Create a new task. Supports: title, column, description, assigned users, deadline (timestamp ms), checklists, color, time tracking, subtasks, custom stickers.`,
    {
      title: z.string().min(1).describe("Task title"),
      columnId: z.string().optional().describe("Column UUID to place the task in (optional per API)"),
      description: z.string().optional().describe("Task description (markdown supported)"),
      assigned: z.array(z.string()).optional().describe("Array of user UUIDs to assign"),
      deadline: z.object({
        deadline: z.number().describe("Deadline timestamp in ms"),
        startDate: z.number().optional().describe("Start date timestamp in ms"),
        withTime: z.boolean().optional().describe("Include time in deadline"),
      }).optional().describe("Deadline settings"),
      checklists: checklists.optional().describe("Checklists with items"),
      color: taskColor.optional(),
      timeTracking: z.object({
        plan: z.number().describe("Planned hours"),
        work: z.number().describe("Worked hours"),
      }).optional().describe("Time tracking (both plan and work are required by the API)"),
      subtasks: z.array(z.string()).optional().describe("Subtask UUIDs"),
      stickers: taskStickers.optional(),
      completed: z.boolean().optional().describe("Create as completed"),
      archived: z.boolean().optional().describe("Create as archived"),
      idempotencyKey: z.string().optional().describe("Repeating a request with the same key returns the already created task"),
      ...taskExtras,
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (params) => {
      try {
        const data = await yougileRequest<unknown>("POST", "tasks", params as Record<string, unknown>);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_update_task",
    `Update a task. Can change: title, description, columnId (move, "-" removes from column), assigned, completed, archived, deadline, checklists, color, timeTracking, subtasks, stickers. To remove deadline or time tracking pass { deleted: true } inside that field. To soft-delete the task set deleted=true.`,
    {
      id: z.string().describe("Task UUID"),
      title: z.string().optional().describe("New title"),
      description: z.string().optional().describe("New FULL description (replaces the whole text). To add text use yougile_append_task_description"),
      descriptionBaseSha256: z.string().optional().describe("Required with description when the card already has one: descriptionSha256 from the yougile_get_task you based the edit on (inside the glued JSON when paged). Protects against overwriting newer text"),
      allowShrink: z.boolean().optional().describe("Set true only to deliberately make the description shorter than it is now"),
      columnId: z.string().optional().describe("Move to column UUID; \"-\" removes the task from its column"),
      assigned: z.array(z.string()).optional().describe("New assigned user UUIDs"),
      completed: z.boolean().optional().describe("Mark as completed"),
      archived: z.boolean().optional().describe("Archive task"),
      deleted: z.boolean().optional().describe("Soft-delete task"),
      deadline: z.object({
        deadline: z.number().optional().describe("Deadline timestamp in ms"),
        startDate: z.number().optional().describe("Start date timestamp in ms"),
        withTime: z.boolean().optional(),
        deleted: z.boolean().optional().describe("true detaches the deadline sticker"),
        empty: z.boolean().optional().describe("true attaches an empty deadline sticker"),
      }).optional().describe("Set, change or remove deadline"),
      color: taskColor.optional(),
      checklists: checklists.optional().describe("Replace checklists"),
      timeTracking: z.object({
        plan: z.number().optional().describe("Planned hours"),
        work: z.number().optional().describe("Worked hours"),
        deleted: z.boolean().optional().describe("true detaches the time tracking sticker"),
      }).optional().describe("Set, change or remove time tracking"),
      subtasks: z.array(z.string()).optional().describe("Replace subtask UUIDs"),
      stickers: taskStickers.optional(),
      ...taskExtras,
    },
    { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async ({ id, descriptionBaseSha256, allowShrink, ...body }) => {
      try {
        if (body.description === undefined) {
          return okJson(await yougileRequest<unknown>("PUT", `tasks/${id}`, body as Record<string, unknown>));
        }
        return await withTaskLock(id, async () => {
          const current = await yougileRequest<Record<string, unknown>>("GET", `tasks/${id}`);
          const cur = typeof current.description === "string" ? current.description : "";
          const next = body.description as string;
          // A passed hash is always checked (an emptied description too); without a hash only an empty card may be written.
          if ((cur || descriptionBaseSha256 !== undefined) && descriptionBaseSha256 !== sha256(cur)) {
            return err(new Error(`Refused: ${descriptionBaseSha256 ? "the description changed since you read it" : "descriptionBaseSha256 is required to replace an existing description"}. Read the task with yougile_get_task and use its descriptionSha256, or add text with yougile_append_task_description`));
          }
          if (next.length < cur.length && !allowShrink) {
            return err(new Error(`Refused: the new description (${next.length} chars) is shorter than the current one (${cur.length}): it may be a preview or a chunk. Pass allowShrink: true only if you really want to cut it`));
          }
          return okJson(await yougileRequest<unknown>("PUT", `tasks/${id}`, body as Record<string, unknown>, undefined, false)); // no 429 retry: a retry would write text checked before the wait
        });
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_append_task_description",
    "Add HTML to the start or end of a task description without resending the whole text. The server reads the full current description, writes old+new and re-reads it. Calls for the same task through this server run one after another; edits by people or other programs between the read and the write are NOT detected by YouGile. If the answer says written=true, NEVER repeat the call (the text would be added twice) — re-read the task instead.",
    {
      id: z.string().describe("Task UUID"),
      html: z.string().min(1).describe("HTML to add, e.g. <p><b>09.12.2026:</b> done X</p>"),
      position: z.enum(["start", "end"]).default("end").describe("Where to add the text"),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async ({ id, html, position }) => withTaskLock(id, async () => {
      let written = false;
      try {
        const before = await yougileRequest<Record<string, unknown>>("GET", `tasks/${id}`);
        const old = typeof before.description === "string" ? before.description : "";
        const next = position === "start" ? html + old : old + html;
        await yougileRequest<unknown>("PUT", `tasks/${id}`, { description: next }, undefined, false); // no 429 retry, see update_task
        written = true;
        let stored: string | null = null;
        let verifyError: string | undefined;
        try {
          const after = await yougileRequest<Record<string, unknown>>("GET", `tasks/${id}`);
          stored = typeof after.description === "string" ? after.description : "";
        } catch (e) { verifyError = e instanceof Error ? e.message : String(e); }
        return okJson({
          id, position, written: true,
          lengthBefore: old.length, lengthSent: next.length,
          ...(stored === null
            ? { verified: false, verifyError, note: "Written, but the check read failed. Do NOT repeat: re-read the task with yougile_get_task." }
            : {
                verified: stored === next, lengthStored: stored.length,
                note: stored === next ? "Saved exactly" : "Stored text differs from what was sent (YouGile HTML normalization or a concurrent edit): compare the visible text with yougile_get_task. Do NOT repeat the call.",
              }),
        });
      } catch (e) {
        if (!written) return err(e);
        return okJson({ id, written: true, verified: false, note: "Written; then an error occurred. Do NOT repeat: re-read the task." });
      }
    })
  );

  server.tool(
    "yougile_get_task_log",
    "Get the change log of a task (newest first): created, renamed, moved between columns (from/to), completed, assignees, deadline and sticker changes, files, with user and time. Events older than one year are not kept. Next page: before = timestamp of the last event of the current page.",
    {
      id: z.string().describe("Task UUID"),
      limit: z.number().int().min(1).max(1000).default(50).describe("Max events"),
      before: z.number().optional().describe("Return events strictly older than this timestamp (ms)"),
    },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async ({ id, limit, before }) => {
      try {
        const qp: Record<string, string | number | boolean> = { limit };
        if (before !== undefined) qp.before = before;
        const data = await yougileRequest<unknown>("GET", `tasks/${id}/log`, undefined, qp);
        return okJson(data, { cursor: "before", hint: "Use a smaller limit." });
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_get_chat_subscribers",
    "Get the list of users subscribed to a task's chat notifications.",
    { taskId: z.string().describe("Task UUID") },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async ({ taskId }) => {
      try {
        const data = await yougileRequest<unknown>("GET", `tasks/${taskId}/chat-subscribers`);
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );

  server.tool(
    "yougile_set_chat_subscribers",
    "Set the list of users subscribed to a task's chat notifications. Replaces existing list.",
    {
      taskId: z.string().describe("Task UUID"),
      userIds: z.array(z.string()).describe("Array of user UUIDs to subscribe"),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async ({ taskId, userIds }) => {
      try {
        const data = await yougileRequest<unknown>("PUT", `tasks/${taskId}/chat-subscribers`, { content: userIds });
        return okJson(data);
      } catch (e) { return err(e); }
    }
  );
}
