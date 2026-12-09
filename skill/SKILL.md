---
name: yougile
description: Rules and verified API facts for managing YouGile through the yougile-mcp tools (68 tools). Use when creating, updating, moving, searching or auditing YouGile tasks, reading long cards or big columns, posting to task chats, attaching files, or managing boards, columns, stickers, roles, departments, group chats and webhooks.
---

# YouGile MCP: rules for agents

Facts below were verified against the live YouGile REST API v2 with `tests/live-check.py` (all 68 tools called; writes go to a throwaway project and to company-level stickers, departments and a webhook that it soft-deletes afterwards; account writes only with a separate flag). Where the official docs and the live API disagree, the live behaviour is written here.

## YOUR CONFIG

Fill in for your project:

```
PROJECT_ID: <project-uuid>
BOARDS:
  - name: "Development"
    id: <board-uuid>
    columns: { Backlog: <uuid>, In Progress: <uuid>, Done: <uuid> }
TASK_COLORS: { task-blue: Features, task-red: Bugs, task-yellow: Infrastructure, task-green: Marketing, task-violet: Product }
```

## Hard rules

1. ALWAYS copy IDs exactly from a `list_*`/`get_*`/`create_*` answer of this session. NEVER shorten, guess or complete an ID: a wrong one returns 404. Projects, boards, columns, tasks, users and stickers use UUIDs; message IDs are integers and sticker state IDs are short strings.
2. Before `yougile_create_task` ALWAYS search for a duplicate: `yougile_list_tasks` by `columnId` of every relevant column (with `fields: ["title"]`) and by `title`. Similar task exists → update it.
3. For any create that may be retried (scripts, after a timeout) ALWAYS pass `idempotencyKey`: a repeat with the same key returns the already created object (tasks, projects, boards, columns).
4. A 5xx answer or a timeout on a write means the outcome is UNKNOWN. Re-read the object before retrying. NEVER blindly repeat the write.
5. `descriptionPreview` and `textPreview` in lists and a single `jsonChunk` page are only parts of the text. NEVER pass them as `description` to `yougile_update_task`: it replaces the whole description and erases the rest.
6. To replace a non-empty description with `yougile_update_task` ALWAYS pass `descriptionBaseSha256` = `descriptionSha256` from your last `yougile_get_task` (it is inside the glued JSON when the answer came in pages). The server refuses the write when the hash is missing or the card changed since you read it: read it again. Any new text shorter than the current one is refused too; pass `allowShrink: true` only when you really mean to make the description shorter.
7. To add a note or a result to an existing description ALWAYS use `yougile_append_task_description` (`position: "start"|"end"`). It reads the full text on the server side, writes old+new and re-reads it. If its answer says `written: true`, NEVER repeat the call, even when `verified` is false: re-read the task instead. YouGile has no conditional write, so an edit made by a person between the server's read and write can be lost; writes through the same server (`update_task` with a description and `append_task_description`) are queued per task.
8. When closing a task ALWAYS attach the result: move it to the Done column, set `completed: true`, and add links to results, a short summary and the date with `yougile_append_task_description`.
9. Card colour ALWAYS has the `task-` prefix: `task-primary`, `task-gray`, `task-red`, `task-pink`, `task-yellow`, `task-green`, `task-turquoise`, `task-blue`, `task-violet`. Without the prefix the API returns 400.
10. All requests, reads included, are limited to 50 per minute per company (shared with every integration of the company). The server retries a 429 up to 3 times, except description writes (`update_task` with a description, `append_task_description`): they return the 429 error at once, nothing is changed, call again after a minute. One tool call can make several API requests (`append_task_description` and `update_task` with a description make 2–3), so in scripts keep at least 1.5 s between calls and fewer than 20 calls a minute.

## Reading big data

- Successful answers are valid JSON within the size limit (default 25 000 characters, server setting `YOUGILE_MCP_CHAR_LIMIT`); errors are plain text. A list page that cannot fit even one item is an object with `error: "Answer too large…"` and a hint.
- Big column: `yougile_list_tasks` with `fields` (e.g. `["title","columnId","timestamp","completed"]`) and `descriptionMaxChars`. When a page still does not fit, the answer has `paging.next = true` and `truncated.nextOffset`: call again with `offset = nextOffset`.
- Fields of a card: `yougile_get_task` with `fields` (e.g. `["title","columnId","completed"]`) returns only them and `id`; add `"description"` to `fields` to get the description too. An answer with the description has `descriptionSha256`.
- Big card or message (long description, big checklist, apiData, long message text): `yougile_get_task` / `yougile_get_message` return pages of the answer's JSON text: `jsonChunk` + `jsonPart` {offset, totalChars, nextOffset, sha256}. Call again with `pageOffset = nextOffset` until `nextOffset` is `null`, glue all `jsonChunk` values in order and parse the result as JSON. `jsonPart.sha256` is the SHA-256 of the glued text; a different hash between pages means the object changed while you read it: start again.
- Who changed what and when (moves between columns, renames, completion, assignees, deadlines, stickers, files): `yougile_get_task_log`, newest first; next page with `before` = timestamp of the last event (`truncated.nextBefore` when the page was cut). Events older than one year are not kept.
- Tasks are ordered newest first; moving a task between columns does not change the order.

## Tasks

- `assigned` is an array of user UUIDs, not an object.
- Deadline: `deadline: { deadline: <ms UTC>, startDate?, withTime? }`; remove with `deadline: { deleted: true }`. Compute milliseconds with code from a date with a time zone, never by hand.
- Time tracking on create needs both `plan` and `work` (hours); remove with `timeTracking: { deleted: true }`.
- Timer: `timer: { seconds, running }`; stopwatch: `stopwatch: { running }`; both detach with `{ deleted: true }` on update.
- Custom stickers on a task: first enable the sticker on the board (`yougile_update_board` with `stickers.custom: { <stickerId>: true }`), then `stickers: { <stickerId>: <stateId> }` on the task. `"-"` detaches. Filter tasks with `stickerId` + `stickerStateId`.
- `columnId: "-"` removes a task from its column. Soft delete: `deleted: true`.
- `deal`, `idTaskCommon`, `idTaskProject`, `apiData` are supported; `deal` works only in CRM projects.

## Chats

- Task chat ID = task UUID. Group chats use their own UUID.
- `yougile_send_message`: `text` is required; `textHtml` and `label` (quick link) are optional. Mention a user with `[!mention:<userId>!]` in `text` and WITHOUT `textHtml`: the user is notified and subscribed to the task chat. With `textHtml` the HTML is stored as is and mentions are not processed.
- Message text CANNOT be edited. `yougile_update_message` changes only `label`, reactions or deletes. `react` MUST be an array, e.g. `["👍"]`; a plain string returns 400 although the docs say string. `[]` removes your reactions. Allowed: 👍 👎 👏 🙂 😀 😕 🎉 ❤ 🚀 ✔.
- `yougile_list_messages` supports `text`, `fromUserId`, `since`, `label`, `includeSystem`, `includeDeleted`; long texts in a list come as `textPreview`; a message that is still too big keeps only its short fields (`id` included) and `itemTruncated`. Read a long message with `yougile_get_message` (pages as described in Reading big data).
- Message IDs are timestamps (integers).
- Creating a group chat needs `users`, `userRoleMap` (roles `owner`, `admin`, `user`) and `roleConfigMap` (per role: `editProperties`, `editAdmins`, `editUsers`, `sendMessages`, `removeMessages`) together. On update `users` replaces the member list entirely.

## Files

- `yougile_upload_file` uploads `contentBase64` + `fileName`, or a local `path` (absolute, regular file up to 50 MB, only inside folders listed in the server setting `YOUGILE_UPLOAD_DIRS`; off by default and in hosted mode). It downloads the stored copy back from `fullUrl` and returns `verified` (size and SHA-256 match); without `fullUrl` in YouGile's answer `verified` stays false. Put the returned `url` (`/user-data/...`) into a description or message, e.g. `<a href="<url>">file</a>`.

## Deletion

- Soft delete with `deleted: true` for projects, boards, columns, tasks, departments, stickers, sticker states, group chats, webhooks, messages.
- Hard delete exists only for project roles (`yougile_delete_project_role`), removing a user from the company (`yougile_delete_user`) and clearing your own status.

## Other verified facts

- `yougile_get_me` returns the key owner. Pass its `id` in `users` when creating a project, otherwise the project is hidden in the UI.
- Sticker fields are `name` (not `title`); states come inside the sticker answer.
- `yougile_list_webhooks` returns a raw array, company-wide; there is no project filter (filter by `filters.location`). Webhook events: `<object>-<event>`, regexp allowed (`task-.*`).
- `yougile_get_board_permissions` answers `{ settings: true|false }` for the key owner.
- CRM: `yougile_create_contact_person` needs a CRM project (otherwise 400 "CRM проект не найден"); `yougile_find_crm_contact` returns 404 when nothing matches.
- API keys (create/list/delete) need the account login and password and are not exposed as tools.

## Tools (68)

| Module | Tools |
|---|---|
| projects | list, get, create, update |
| boards | list, get, create, update, get_board_permissions |
| columns | list, get, create, update |
| tasks | list, get (description in parts), create, update, append_task_description, get_task_log, get/set chat subscribers |
| chat | list/send/get/update/delete message, send_typing, group chats list/get/create/update |
| users | list, get, get_me, invite, update, delete, set_my_status, clear_my_status |
| company | get, update |
| departments | list, get, create, update |
| project roles | list, get, create, update, delete |
| string stickers | list, get, create, update, create/update state |
| sprint stickers | list, get, create, update, create/update state |
| webhooks | list, create, update |
| files | upload_file |
| crm | create_contact_person, find_crm_contact |
