import axios, { AxiosError, AxiosRequestConfig } from "axios";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";

const API_BASE_URL = process.env.YOUGILE_API_HOST_URL || "https://yougile.com/api-v2";
export const CHARACTER_LIMIT = Number(process.env.YOUGILE_MCP_CHAR_LIMIT) || 25000;
const MAX_429_RETRIES = 3;

// Per-request API key (for multi-user hosted mode)
export const apiKeyStore = new AsyncLocalStorage<string>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function yougileRequest<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  data?: Record<string, unknown> | unknown[] | FormData,
  params?: Record<string, string | number | boolean>,
  retry429 = true
): Promise<T> {
  // Every path segment is a fixed name or an ID: letters, digits, "-" and "_" only.
  // This stops "../" or "?" in an ID from sending a request to another route.
  if (!path.split("/").every((seg) => /^[A-Za-z0-9_-]+$/.test(seg))) {
    throw new Error(`Invalid ID in request path: use the exact ID from a previous answer (${path.slice(0, 80)})`);
  }
  const apiKey = apiKeyStore.getStore() || process.env.YOUGILE_API_KEY || "";
  const isForm = typeof FormData !== "undefined" && data instanceof FormData;
  const config: AxiosRequestConfig = {
    method,
    url: `${API_BASE_URL}/${path}`,
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      ...(isForm ? {} : { "Content-Type": "application/json" }),
    },
    timeout: isForm ? 120000 : 30000,
  };
  if (method !== "GET" && data) config.data = data;
  if (params) config.params = params;

  // 429 = request was rejected before processing, so a retry cannot duplicate a write.
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await axios(config);
      return response.data;
    } catch (e) {
      if (retry429 && e instanceof AxiosError && e.response?.status === 429 && attempt < MAX_429_RETRIES) {
        const retryAfter = Number(e.response.headers?.["retry-after"]);
        await sleep(retryAfter > 0 ? retryAfter * 1000 : 20000);
        continue;
      }
      throw e;
    }
  }
}

export function handleError(error: unknown): string {
  if (error instanceof AxiosError) {
    if (error.response) {
      const s = error.response.status;
      const body = JSON.stringify(error.response.data);
      if (s === 401) return "Error: Not authorized. Check your YOUGILE_API_KEY.";
      if (s === 403) return `Error: Access denied (403). ${body}`;
      if (s === 404) return `Error: Resource not found (404). Check the full UUID. ${body}`;
      if (s === 429) return "Error: Rate limit exceeded (50 requests/min per company). The request was rejected, nothing was changed. Wait a minute and call again.";
      if (s >= 500 && error.config?.method !== "get") return `Error: API returned ${s}. Outcome UNKNOWN: re-read the object before retrying the write. ${body}`;
      return `Error: API returned ${s}. ${body}`;
    }
    if (error.code === "ECONNABORTED") return "Error: Request timed out. For writes the outcome is unknown: re-read before retrying.";
    return `Error: Network error — ${error.message}`;
  }
  return `Error: ${error instanceof Error ? error.message : String(error)}`;
}

export function truncate(text: string): string {
  if (text.length <= CHARACTER_LIMIT) return text;
  return text.slice(0, CHARACTER_LIMIT) + "\n\n--- TRUNCATED (response too large, use limit/offset to paginate) ---";
}

export function ok(text: string) {
  return { content: [{ type: "text" as const, text: truncate(text) }] };
}

const okRaw = (text: string) => ({ content: [{ type: "text" as const, text }] });
const tooBig = (hint: string) =>
  okRaw(JSON.stringify({ error: "Answer too large for one response", limit: CHARACTER_LIMIT, hint }));

const LONG_TEXT_FIELDS = ["description", "text", "textHtml"];
const PREVIEW_HINT: Record<string, string> = {
  description: "Preview only. Read the full text with yougile_get_task (pageOffset when paged); to add text use yougile_append_task_description.",
  text: "Preview only: the message is longer than one answer allows.",
  textHtml: "Preview only: the message is longer than one answer allows.",
};

/**
 * Move a long text field into `<field>Preview` + `<field>Truncated` (the original field is removed, so a
 * preview can never be copied back as the full text). Keeps the original length if already cut.
 */
function clipField<T>(item: T, field: string, max: number): T {
  const o = item as Record<string, unknown>;
  if (!o || typeof o[field] !== "string" || (o[field] as string).length <= max) return item;
  const { [field]: full, ...rest } = o as Record<string, string>;
  return {
    ...rest,
    [`${field}Preview`]: full.slice(0, max),
    [`${field}Truncated`]: { returnedChars: max, totalChars: full.length, hint: PREVIEW_HINT[field] },
  } as T;
}
const clipAll = <T>(item: T, max: number): T => LONG_TEXT_FIELDS.reduce((it, f) => clipField(it, f, max), item);
export const clipDescription = <T>(item: T, max: number): T => clipField(item, "description", max);

/**
 * Compact JSON that is always complete, valid JSON and never over CHARACTER_LIMIT:
 * - a list that does not fit returns the items that fit (long description/text fields become previews),
 *   `paging.next = true` and a cursor in `truncated` (`nextOffset`, or `nextBefore` for the task log);
 * - a single object with long description/text fields returns previews;
 * - anything else that does not fit returns an explicit error object with `hint` instead of cut JSON.
 */
export function okJson(data: unknown, opts: { cursor?: "offset" | "before"; hint?: string } = {}) {
  const cursor = opts.cursor ?? "offset";
  const hint = opts.hint ?? "Ask for less data: a smaller limit or narrower filters";
  const s = JSON.stringify(data ?? null);
  if (s.length <= CHARACTER_LIMIT) return okRaw(s);
  const d = data as { content?: unknown[]; paging?: Record<string, unknown> } | null;
  if (d && Array.isArray(d.content)) {
    const items: unknown[] = [];
    let size = 800;
    for (const raw of d.content) {
      let it = clipAll(raw, Math.floor(CHARACTER_LIMIT / 8));
      // An item that is still huge (reactions, checklists, apiData) keeps only its short fields, so its id is never lost.
      const itSize = JSON.stringify(it).length;
      if (itSize > CHARACTER_LIMIT / 4 && it && typeof it === "object") {
        const short = Object.entries(it as Record<string, unknown>).filter(([, v]) => JSON.stringify(v ?? null).length <= 300);
        it = { ...Object.fromEntries(short), itemTruncated: { totalChars: itSize, hint: "Too big for a list: read this item with its get_ tool (pages)." } };
      }
      size += JSON.stringify(it).length + 1;
      if (size > CHARACTER_LIMIT && items.length) break;
      items.push(it);
    }
    const build = () => {
      const cut = items.length < d.content!.length;
      const last = items[items.length - 1] as Record<string, unknown> | undefined;
      const offset = Number(d.paging?.offset ?? 0);
      const next = cursor === "offset" ? { nextOffset: offset + items.length } : { nextBefore: last?.timestamp ?? null };
      return JSON.stringify({
        ...d,
        paging: { ...(d.paging ?? {}), ...(cut ? { next: true } : {}) },
        content: items,
        ...(cut ? { truncated: { returned: items.length, ofInPage: d.content!.length, ...next, hint: `Answer too large: continue with ${cursor === "offset" ? "offset=nextOffset" : "before=nextBefore"}. ${hint}` } } : {}),
      });
    };
    let out = build();
    while (out.length > CHARACTER_LIMIT && items.length > 1) {
      items.pop();
      out = build();
    }
    return out.length <= CHARACTER_LIMIT ? okRaw(out) : tooBig(`Even one item does not fit. ${hint}`);
  }
  if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    const longest = Math.max(0, ...LONG_TEXT_FIELDS.map((f) => (typeof o[f] === "string" ? (o[f] as string).length : 0)));
    let max = longest;
    let out = s;
    while (out.length > CHARACTER_LIMIT && max > 200) {
      max = Math.floor(max * 0.85);
      const c = clipAll(data, max) as Record<string, unknown>;
      for (const f of LONG_TEXT_FIELDS) {
        const t = c[`${f}Truncated`] as Record<string, unknown> | undefined;
        if (t && typeof o[f] === "string") t.totalChars = (o[f] as string).length;
      }
      out = JSON.stringify(c);
    }
    if (out.length <= CHARACTER_LIMIT) return okRaw(out);
  }
  return tooBig(hint);
}

// One answer that may be bigger than the limit: either the whole JSON, or a page of its JSON text.
// Glued pages (jsonChunk in order) are exactly the full JSON; jsonPart.sha256 is the SHA-256 of that text.
export function pagedJson(data: unknown, offset: number) {
  const whole = JSON.stringify(data);
  const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
  if (offset === 0 && whole.length <= CHARACTER_LIMIT) return text(whole);
  if (offset >= whole.length) return err(new Error(`pageOffset ${offset} is beyond the answer length ${whole.length}`));
  const sha = createHash("sha256").update(whole).digest("hex");
  const build = (n: number) => {
    let end = Math.min(offset + n, whole.length);
    const c = whole.charCodeAt(end - 1);
    if (end < whole.length && c >= 0xd800 && c <= 0xdbff) end--; // keep surrogate pairs whole
    const chunk = whole.slice(offset, end);
    return JSON.stringify({ jsonChunk: chunk, jsonPart: { offset, returnedChars: chunk.length, totalChars: whole.length,
      nextOffset: end < whole.length ? end : null, sha256: sha,
      hint: "The full answer is too big: call again with pageOffset=nextOffset until null, glue all jsonChunk values in order and parse the result as JSON." } });
  };
  let n = CHARACTER_LIMIT;
  let out = build(n);
  while (out.length > CHARACTER_LIMIT && n > 1) { n = Math.floor(n * 0.85); out = build(n); }
  return text(out);
}

export function err(error: unknown) {
  return { isError: true, content: [{ type: "text" as const, text: handleError(error) }] };
}
