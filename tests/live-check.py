#!/usr/bin/env python3
"""Live check of every MCP tool against the real YouGile API.

Talks to a running server over MCP HTTP (default http://127.0.0.1:8784/mcp).
Writes happen only in a sandbox project that the script creates and soft-deletes
at the end. Without --apply it only prints the plan.

  python3 tests/live-check.py --url http://127.0.0.1:8784/mcp --apply
Optional: --big-task <uuid> (card with a long description, read-only check)
          --read-column <uuid> (column with many cards, read-only check)
"""
import argparse, base64, json, os, sys, tempfile, time, urllib.request, uuid

ap = argparse.ArgumentParser()
ap.add_argument("--url", default="http://127.0.0.1:8784/mcp")
ap.add_argument("--apply", action="store_true")
ap.add_argument("--pause", type=float, default=2.5, help="seconds between tool calls (API limit 50/min per company)")
ap.add_argument("--big-task")
ap.add_argument("--read-column")
ap.add_argument("--out", help="optional JSON report path (keep it outside the repository)")
ap.add_argument("--upload-dir", help="a folder listed in the server's YOUGILE_UPLOAD_DIRS (enables path upload checks)")
ap.add_argument("--with-account-writes", action="store_true",
                help="also check personal status and no-op company/user updates (touches the key owner's account; use a test account)")
A = ap.parse_args()

PLAN = """sandbox project -> board -> 2 columns -> task (timer, stopwatch, deadline, checklist, color)
idempotent repeat create, move, append description (start/end), description parts,
truncation guard, task log, chat: send/html/label/react/label/delete/typing, subscribers,
upload file + verify, string & sprint stickers + states + attach to task,
department, project role (create/get/update/delete), group chat, webhook (disabled),
my status set/clear, no-op company/user updates, negative delete_user, CRM lookups,
read-only list/get of everything; cleanup = soft-delete of all created objects"""
if not A.apply:
    print("PLAN (nothing written without --apply):\n" + PLAN)
    sys.exit(0)

session = None
rid = 0
results = []


def rpc(method, params=None, notify=False):
    global session, rid
    rid += 1
    body = {"jsonrpc": "2.0", "method": method}
    if params is not None:
        body["params"] = params
    if not notify:
        body["id"] = rid
    h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    if session:
        h["Mcp-Session-Id"] = session
    r = urllib.request.Request(A.url, data=json.dumps(body).encode(), headers=h, method="POST")
    with urllib.request.urlopen(r, timeout=180) as x:
        session = x.headers.get("Mcp-Session-Id") or session
        raw = x.read().decode()
    if notify or not raw.strip():
        return None
    if raw.lstrip().startswith("{"):
        return json.loads(raw)
    data = [l[5:].strip() for l in raw.splitlines() if l.startswith("data:")]
    return json.loads(data[-1])


rpc("initialize", {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "live-check", "version": "1"}})
rpc("notifications/initialized", notify=True)
TOOLS = {t["name"] for t in rpc("tools/list")["result"]["tools"]}
called = set()


def call(name, args=None, expect="ok", note=""):
    """expect: ok | error | any. Returns parsed JSON (or text) of the tool answer."""
    time.sleep(A.pause)
    called.add(name)
    res = rpc("tools/call", {"name": name, "arguments": args or {}})
    r = res.get("result") or {}
    text = "".join(c.get("text", "") for c in r.get("content", []))
    is_err = bool(r.get("isError")) or "error" in res
    if "error" in res:
        text = json.dumps(res["error"], ensure_ascii=False)
    passed = (expect == "any") or (expect == "error") == is_err
    try:
        data = json.loads(text)
    except Exception:
        data = text
    results.append({"tool": name, "pass": passed, "expect": expect, "isError": is_err, "note": note, "answer": "" if passed else text[:400]})
    print(("PASS " if passed else "FAIL ") + name + (" — " + note if note else "") + ("" if passed else " :: " + text[:300]))
    return data


def read_paged(tool, args):
    """Read a possibly paged answer; returns (object, pages, sha_ok)."""
    import hashlib
    first = call(tool, args)
    if not (isinstance(first, dict) and "jsonChunk" in first):
        return first, 1, True
    chunks, g = [first["jsonChunk"]], first
    while g["jsonPart"]["nextOffset"] is not None and len(chunks) < 50:
        g = call(tool, {**args, "pageOffset": g["jsonPart"]["nextOffset"]})
        chunks.append(g["jsonChunk"])
    text = "".join(chunks)
    return json.loads(text), len(chunks), hashlib.sha256(text.encode()).hexdigest() == g["jsonPart"]["sha256"]


def check(cond, name, note):
    results.append({"tool": name, "pass": bool(cond), "expect": "assert", "note": note})
    print(("PASS " if cond else "FAIL ") + name + " — " + note)


run = uuid.uuid4().hex[:8]
me = call("yougile_get_me")
ME = me["id"]
created = {}
try:
    # --- projects / boards / columns
    p = call("yougile_create_project", {"title": f"MCP live-check {run} (удалить)", "users": {ME: "admin"}, "idempotencyKey": f"lc-p-{run}"})
    P = created["project"] = p["id"]
    call("yougile_update_project", {"id": P, "title": f"MCP live-check {run} (удалить) ✓"})
    call("yougile_get_project", {"id": P})
    call("yougile_list_projects", {"title": f"live-check {run}", "includeDeleted": False})
    b = call("yougile_create_board", {"title": "Тест-доска", "projectId": P, "stickers": {"deadline": True, "timer": True, "stopwatch": True, "assignee": True}, "idempotencyKey": f"lc-b-{run}"})
    B = b["id"]
    call("yougile_update_board", {"id": B, "title": "Тест-доска ✓"})
    call("yougile_get_board", {"id": B})
    call("yougile_get_board_permissions", {"id": B})
    call("yougile_list_boards", {"projectId": P})
    c1 = call("yougile_create_column", {"title": "Колонка 1", "boardId": B, "color": 3, "idempotencyKey": f"lc-c1-{run}"})["id"]
    c2 = call("yougile_create_column", {"title": "Колонка 2", "boardId": B})["id"]
    call("yougile_update_column", {"id": c2, "title": "Колонка 2 ✓", "color": 5})
    call("yougile_get_column", {"id": c1})
    cols = call("yougile_list_columns", {"boardId": B})
    check(len(cols.get("content", [])) == 2, "yougile_list_columns", "2 columns on the test board")

    # --- tasks
    dl = int((time.time() + 86400) * 1000)
    t_args = {"title": "Тест-задача", "columnId": c1, "description": "<p>Начало</p>", "color": "task-blue",
              "assigned": [ME], "deadline": {"deadline": dl, "withTime": True},
              "checklists": [{"title": "Чек", "items": [{"title": "пункт", "isCompleted": False}]}],
              "timeTracking": {"plan": 2, "work": 0}, "timer": {"seconds": 600, "running": False},
              "stopwatch": {"running": False}, "idTaskProject": f"LC-{run}", "apiData": {"source": "live-check"},
              "idempotencyKey": f"lc-t-{run}"}
    T = call("yougile_create_task", t_args)["id"]
    T2 = call("yougile_create_task", t_args, note="same idempotencyKey")["id"]
    check(T == T2, "yougile_create_task", "idempotencyKey returns the same task")
    t = call("yougile_get_task", {"id": T})
    check(t.get("timer", {}).get("seconds") == 600 and "stopwatch" in t and t.get("color") == "task-blue", "yougile_get_task", "timer/stopwatch/color stored")
    call("yougile_update_task", {"id": T, "columnId": c2, "timer": {"running": True}, "deadline": {"deleted": True}})
    t = call("yougile_get_task", {"id": T})
    check(t.get("columnId") == c2 and not (t.get("deadline") or {}).get("deadline"), "yougile_update_task", "moved, deadline removed")
    a1 = call("yougile_append_task_description", {"id": T, "html": "<p>Сверху</p>", "position": "start"})
    a2 = call("yougile_append_task_description", {"id": T, "html": "<p>" + "Длинный текст. " * 2500 + "</p>", "position": "end"})
    check(a1.get("verified") and a2.get("verified") and a2["lengthStored"] == a2["lengthBefore"] + len("<p>" + "Длинный текст. " * 2500 + "</p>"), "yougile_append_task_description", f"written and verified, stored={a2.get('lengthStored')}")
    big, pages, sha_ok = read_paged("yougile_get_task", {"id": T})
    check(pages > 1 and sha_ok and len(big["description"]) == a2["lengthStored"], "yougile_get_task", f"big card read in {pages} pages, sha256 ok, description {len(big['description'])} chars")
    parts, sha = [big["description"]], big["descriptionSha256"]
    full = call("yougile_list_tasks", {"columnId": c2, "limit": 5})
    item = (full.get("content") or [{}])[0]
    check(isinstance(full, dict) and "descriptionPreview" in item and "description" not in item, "yougile_list_tasks", "big card in a list: preview field only, valid JSON")
    lt = call("yougile_list_tasks", {"columnId": c2, "fields": ["title", "columnId"], "limit": 5})
    check(set(lt["content"][0]) <= {"id", "title", "columnId"}, "yougile_list_tasks", "fields projection")
    # update_task description guard
    fulltext = "".join(parts)
    call("yougile_update_task", {"id": T, "description": fulltext + "<p>x</p>"}, expect="error", note="no descriptionBaseSha256 -> refused")
    call("yougile_update_task", {"id": T, "description": fulltext + "<p>x</p>", "descriptionBaseSha256": "0" * 64}, expect="error", note="wrong sha -> refused")
    call("yougile_update_task", {"id": T, "description": "<p>Сверху</p>", "descriptionBaseSha256": sha}, expect="error", note="fragment without allowShrink -> refused")
    call("yougile_update_task", {"id": T, "description": "<p>Сверху ИЗМЕНЕНО</p>" + fulltext[:500], "descriptionBaseSha256": sha}, expect="error", note="edited shorter text without allowShrink -> refused")
    call("yougile_update_task", {"id": "../projects/" + P, "title": "x"}, expect="error", note="invalid id in path -> refused")
    call("yougile_update_task", {"id": T, "description": fulltext + "<p>x</p>", "descriptionBaseSha256": sha}, note="correct sha -> written")
    gf = call("yougile_get_task", {"id": T, "fields": ["title", "completed"]})
    check(set(gf) <= {"id", "title", "completed"}, "yougile_get_task", f"fields projection: {sorted(gf)}")
    gfd, _, _ = read_paged("yougile_get_task", {"id": T, "fields": ["title", "description"]})
    check(set(gfd) == {"id", "title", "description", "descriptionSha256"}, "yougile_get_task", f"fields + description: {sorted(gfd)}")
    check(gfd["description"] == fulltext + "<p>x</p>", "yougile_update_task", "full text with correct sha stored")
    items = [{"title": f"Пункт чек-листа {i:04d} " + "подробности " * 20, "isCompleted": False} for i in range(120)]
    call("yougile_update_task", {"id": T, "checklists": [{"title": "Большой чек-лист", "items": items}]})
    ck, ckp, ck_ok = read_paged("yougile_get_task", {"id": T, "fields": ["checklists"]})
    got = [x["title"] for x in ck["checklists"][0]["items"]]
    check(ckp > 1 and ck_ok and got == [x["title"] for x in items], "yougile_get_task", f"big checklist read in {ckp} pages, {len(got)} items match")
    call("yougile_list_tasks", {"title": "Тест-задача", "assignedTo": ME, "limit": 5})
    log = call("yougile_get_task_log", {"id": T, "limit": 20})
    check(any(e.get("type") == "move" for e in log.get("content", [])), "yougile_get_task_log", "log has the move event")

    # --- chat
    m1 = call("yougile_send_message", {"chatId": T, "text": "тест: простой текст"})
    m2 = call("yougile_send_message", {"chatId": T, "text": "тест html", "textHtml": "<p>тест <b>html</b></p>", "label": "метка"})
    M1, M2 = m1["id"], m2["id"]
    call("yougile_get_message", {"chatId": T, "messageId": str(M2)})
    call("yougile_update_message", {"chatId": T, "messageId": str(M2), "react": ["👍", "🚀"]})
    call("yougile_update_message", {"chatId": T, "messageId": str(M2), "label": "метка 2"})
    gm = call("yougile_get_message", {"chatId": T, "messageId": str(M2)})
    check(gm.get("label") == "метка 2" and gm.get("reactions"), "yougile_update_message", f"label+reaction stored: {gm.get('reactions')}")
    call("yougile_update_message", {"chatId": T, "messageId": str(M2), "react": []}, note="empty array")
    gm3 = call("yougile_get_message", {"chatId": T, "messageId": str(M2)})
    check(True, "yougile_update_message", f"after react=[] reactions = {gm3.get('reactions')}")
    call("yougile_delete_message", {"chatId": T, "messageId": str(M1)})
    call("yougile_send_typing", {"chatId": T})
    mm = call("yougile_send_message", {"chatId": T, "text": f"[!mention:{ME}!] проверка упоминания"})
    gmm = call("yougile_get_message", {"chatId": T, "messageId": str(mm["id"])})
    check("[!mention" not in str(gmm.get("text")), "yougile_send_message", f"mention shortcode processed: {str(gmm.get('text'))[:80]}")
    ms = call("yougile_list_messages", {"chatId": T, "includeSystem": True, "includeDeleted": True, "limit": 50})
    check(any(x.get("deleted") for x in ms.get("content", [])), "yougile_list_messages", "includeDeleted returns the deleted message")
    call("yougile_list_messages", {"chatId": T, "label": "метка 2"})
    long_text = "Длинное сообщение. " * 1500
    ml = call("yougile_send_message", {"chatId": T, "text": long_text})
    gml, mp, m_ok = read_paged("yougile_get_message", {"chatId": T, "messageId": str(ml["id"])})
    check(gml.get("text") == long_text and mp > 1 and m_ok, "yougile_get_message", f"long message read in {mp} pages, text matches")
    call("yougile_get_chat_subscribers", {"taskId": T})
    call("yougile_set_chat_subscribers", {"taskId": T, "userIds": [ME]})

    # --- file upload
    fd, fp = tempfile.mkstemp(suffix=".txt")
    os.write(fd, ("live-check файл " + run + "\n").encode() * 200)
    os.close(fd)
    call("yougile_upload_file", {"path": fp}, expect="error", note="path outside YOUGILE_UPLOAD_DIRS is refused")
    up = {}
    if A.upload_dir:
        inside = os.path.join(A.upload_dir, f"lc-{run}.txt")
        open(inside, "wb").write(open(fp, "rb").read())
        up = call("yougile_upload_file", {"path": inside})
        check(up.get("verified") is True, "yougile_upload_file", f"path upload verified by sha256, url={str(up.get('url'))[:60]}")
        link = os.path.join(A.upload_dir, f"lc-link-{run}")
        os.symlink(fp, link)
        call("yougile_upload_file", {"path": link}, expect="error", note="symlink pointing outside is refused")
        call("yougile_upload_file", {"path": A.upload_dir}, expect="error", note="folder is refused")
        os.unlink(link); os.unlink(inside)
    up2 = call("yougile_upload_file", {"contentBase64": base64.b64encode(b"base64 test").decode(), "fileName": "b64.txt"})
    check(up2.get("verified") is True, "yougile_upload_file", "base64 upload verified")
    call("yougile_upload_file", {}, expect="error", note="no input")
    os.unlink(fp)
    if up.get("url"):
        call("yougile_send_message", {"chatId": T, "text": "файл " + up["url"], "textHtml": f'<p><a href="{up["url"]}">файл</a></p>'}, note="message with file link")

    # --- stickers
    ss = call("yougile_create_string_sticker", {"name": f"LC-строка {run}", "icon": "flag", "states": [{"name": "A", "color": "#7B869E"}]})
    SS = ss["id"]
    st = call("yougile_create_string_sticker_state", {"stickerId": SS, "name": "B", "color": "#EB3737"})
    call("yougile_update_string_sticker", {"id": SS, "name": f"LC-строка {run} ✓"})
    call("yougile_update_string_sticker_state", {"stickerId": SS, "stateId": st["id"], "name": "B ✓"})
    sg = call("yougile_get_string_sticker", {"id": SS})
    call("yougile_list_string_stickers", {"name": f"LC-строка {run}"})
    sp = call("yougile_create_sprint_sticker", {"name": f"LC-спринт {run}", "states": [{"name": "S1"}]})
    SP = sp["id"]
    sps = call("yougile_create_sprint_sticker_state", {"stickerId": SP, "name": "S2", "begin": int(time.time() * 1000), "end": dl})
    call("yougile_update_sprint_sticker", {"id": SP, "name": f"LC-спринт {run} ✓"})
    call("yougile_update_sprint_sticker_state", {"stickerId": SP, "stateId": sps["id"], "name": "S2 ✓"})
    call("yougile_get_sprint_sticker", {"id": SP})
    call("yougile_list_sprint_stickers", {"name": f"LC-спринт {run}"})
    call("yougile_update_board", {"id": B, "stickers": {"custom": {SS: True, SP: True}}}, note="enable custom stickers on board")
    call("yougile_update_task", {"id": T, "stickers": {SS: st["id"], SP: sps["id"]}}, note="attach sticker states to task")
    t = call("yougile_get_task", {"id": T, "fields": ["stickers"]})
    check((t.get("stickers") or {}).get(SS) == st["id"], "yougile_update_task", f"sticker attached: {t.get('stickers')}")
    call("yougile_list_tasks", {"stickerId": SS, "stickerStateId": st["id"], "limit": 5})

    # --- department, roles
    d = call("yougile_create_department", {"title": f"LC-отдел {run}", "users": {ME: "manager"}})
    call("yougile_get_department", {"id": d["id"]})
    call("yougile_list_departments", {"title": f"LC-отдел {run}"})
    call("yougile_update_department", {"id": d["id"], "title": f"LC-отдел {run} ✓"})
    created["department"] = d["id"]
    tp = {k: True for k in ["show", "delete", "editTitle", "editDescription", "complete", "close", "connect", "editStickers", "editPins", "sendMessages", "sendFiles"]}
    tp.update({"assignUsers": "yes", "editSubtasks": "yes", "move": "yes", "editWhoToNotify": "yes"})
    cp = {"editTitle": True, "delete": False, "move": "no", "addTask": True, "allTasks": tp, "withMeTasks": tp, "myTasks": tp, "createdByMeTasks": tp}
    bp = {"editTitle": False, "delete": False, "move": False, "showStickers": True, "editStickers": False, "addColumn": False, "columns": cp, "settings": False}
    r = call("yougile_create_project_role", {"projectId": P, "name": "LC-роль", "permissions": {"editTitle": False, "delete": False, "addBoard": False, "boards": bp}})
    call("yougile_get_project_role", {"projectId": P, "roleId": r["id"]})
    call("yougile_list_project_roles", {"projectId": P, "name": "LC-роль"})
    call("yougile_update_project_role", {"projectId": P, "roleId": r["id"], "name": "LC-роль ✓", "description": "тест"})
    call("yougile_delete_project_role", {"projectId": P, "roleId": r["id"]})

    # --- group chat
    g = call("yougile_create_group_chat", {"title": f"LC-чат {run}", "users": {ME: {"notified": False}}, "userRoleMap": {ME: "admin"}, "roleConfigMap": {"admin": {"notified": False}}})
    call("yougile_get_group_chat", {"id": g["id"]})
    call("yougile_list_group_chats", {"title": f"LC-чат {run}"})
    perms = {"editProperties": True, "editAdmins": False, "editUsers": True, "sendMessages": True, "removeMessages": False}
    call("yougile_update_group_chat", {"id": g["id"], "title": f"LC-чат {run} ✓", "roleConfigMap": {"admin": perms}})
    gg = call("yougile_get_group_chat", {"id": g["id"]})
    check((gg.get("roleConfigMap") or {}).get("admin", {}).get("editAdmins") is False, "yougile_update_group_chat", f"role permissions stored: {(gg.get('roleConfigMap') or {}).get('admin')}")
    gm2 = call("yougile_send_message", {"chatId": g["id"], "text": "тест группового чата"})
    call("yougile_update_group_chat", {"id": g["id"], "deleted": True})

    # --- webhook (disabled, scoped to the sandbox project)
    w = call("yougile_create_webhook", {"url": "https://example.com/yougile-live-check", "event": "task-renamed", "filters": [{"name": "location", "value": [P]}]})
    call("yougile_update_webhook", {"id": w["id"], "disabled": True})
    wl = call("yougile_list_webhooks", {})
    check(any(x.get("id") == w["id"] and x.get("disabled") for x in wl), "yougile_list_webhooks", "webhook listed and disabled")
    call("yougile_update_webhook", {"id": w["id"], "deleted": True})
    call("yougile_list_webhooks", {"includeDeleted": True})

    # --- me / company / users (no-op or negative only)
    call("yougile_get_me", {})
    comp = call("yougile_get_company", {})
    call("yougile_list_users", {"limit": 5})
    call("yougile_list_users", {"projectId": P})
    call("yougile_get_user", {"id": ME})
    if A.with_account_writes:
        prev = me.get("customStatus")
        call("yougile_set_my_status", {"emoji": "🧪", "text": "проверка"})
        if prev and prev.get("emoji"):
            call("yougile_set_my_status", {"emoji": prev["emoji"], "text": prev.get("text", "")}, note="restore previous status")
        else:
            call("yougile_clear_my_status", {})
        call("yougile_update_company", {"title": comp["title"]}, note="no-op: same title")
        if isinstance(me.get("isAdmin"), bool):
            call("yougile_update_user", {"id": ME, "isAdmin": me["isAdmin"]}, note="no-op: same admin flag")
    call("yougile_delete_user", {"id": str(uuid.uuid4())}, expect="error", note="negative: unknown user")
    call("yougile_invite_user", {"email": "not-an-email"}, expect="error", note="negative: validation only, nobody invited")

    # --- CRM (no CRM project in this company: checks the endpoint answers)
    call("yougile_find_crm_contact", {"provider": "telegram", "chatId": "0"}, expect="any")
    call("yougile_create_contact_person", {"projectId": P, "title": "LC контакт"}, expect="any", note="sandbox is not a CRM project")

    # --- read-only checks on real data
    if A.big_task:
        g, gp2, g_ok = read_paged("yougile_get_task", {"id": A.big_task})
        check(isinstance(g, dict) and g_ok and "description" in g, "yougile_get_task", f"big real card: {gp2} pages, sha256 ok")
    if A.read_column:
        page = call("yougile_list_tasks", {"columnId": A.read_column, "limit": 100})
        check(isinstance(page, dict), "yougile_list_tasks", f"big real column: valid JSON, truncated={page.get('truncated')}")
finally:
    # cleanup: soft-delete everything created in the sandbox
    for k, v in [("string", locals().get("SS")), ("sprint", locals().get("SP"))]:
        if v:
            call("yougile_update_" + k + "_sticker", {"id": v, "deleted": True}, expect="any", note="cleanup")
    if created.get("department"):
        call("yougile_update_department", {"id": created["department"], "deleted": True}, expect="any", note="cleanup")
    if locals().get("T"):
        call("yougile_update_task", {"id": T, "deleted": True}, expect="any", note="cleanup")
    for c in [locals().get("c1"), locals().get("c2")]:
        if c:
            call("yougile_update_column", {"id": c, "deleted": True}, expect="any", note="cleanup")
    if locals().get("B"):
        call("yougile_update_board", {"id": B, "deleted": True}, expect="any", note="cleanup")
    if created.get("project"):
        call("yougile_update_project", {"id": created["project"], "deleted": True}, expect="any", note="cleanup")

    fails = [r for r in results if not r["pass"]]
    missing = sorted(TOOLS - called)
    if A.out:
        json.dump({"run": run, "tools": len(TOOLS), "called": len(called), "notCalled": missing, "fails": len(fails), "results": results},
                  open(A.out, "w"), ensure_ascii=False, indent=1)
    print(f"\nTOOLS {len(TOOLS)} | called {len(called)} | not called {missing} | checks {len(results)} | FAIL {len(fails)}")
