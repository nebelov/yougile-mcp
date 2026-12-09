import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { open, realpath } from "node:fs/promises";
import { basename, isAbsolute, sep } from "node:path";
import { createHash } from "node:crypto";
import axios from "axios";
import { yougileRequest, okJson, err, apiKeyStore } from "../services/api.js";

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const MAX_BYTES = 50 * 1024 * 1024;
// Local paths are OFF unless YOUGILE_UPLOAD_DIRS lists allowed folders (separated by ":").
const UPLOAD_DIRS = (process.env.YOUGILE_UPLOAD_DIRS || "").split(":").filter(Boolean);

async function readAllowedFile(path: string): Promise<Buffer> {
  if (!UPLOAD_DIRS.length) throw new Error("Local paths are disabled: set YOUGILE_UPLOAD_DIRS on the server or pass contentBase64");
  if (!isAbsolute(path)) throw new Error("path must be absolute");
  const real = await realpath(path); // resolves symlinks
  const roots = await Promise.all(UPLOAD_DIRS.map((d) => realpath(d).catch(() => "")));
  if (!roots.some((r) => r && (real === r || real.startsWith(r + sep)))) throw new Error("path is outside YOUGILE_UPLOAD_DIRS");
  const fh = await open(real, "r"); // read through the same handle that was checked
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error("path is not a regular file");
    if (st.size > MAX_BYTES) throw new Error("file is larger than 50 MB");
    return await fh.readFile();
  } finally {
    await fh.close();
  }
}

export function registerFileTools(server: McpServer) {
  server.tool(
    "yougile_upload_file",
    "Upload a file to YouGile and get its URL, then put the URL into a task description or chat message. Pass a local path (local server only) or base64 content with a file name. The tool downloads the uploaded copy back and compares size and SHA-256.",
    {
      path: z.string().optional().describe("Absolute path of a local file; works only inside folders listed in the server's YOUGILE_UPLOAD_DIRS, never in hosted mode"),
      contentBase64: z.string().optional().describe("File content in base64 (alternative to path)"),
      fileName: z.string().optional().describe("File name; required with contentBase64, defaults to the path's name"),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async ({ path, contentBase64, fileName }) => {
      try {
        if (!!path === !!contentBase64) return err(new Error("Pass exactly one of path or contentBase64"));
        if (path && apiKeyStore.getStore()) return err(new Error("Local paths are disabled in hosted mode: pass contentBase64"));
        const buf = path ? await readAllowedFile(path) : Buffer.from(contentBase64!, "base64");
        if (buf.length > MAX_BYTES) return err(new Error("file is larger than 50 MB"));
        const name = fileName || (path ? basename(path) : "");
        if (!name) return err(new Error("fileName is required with contentBase64"));
        const form = new FormData();
        form.append("file", new Blob([buf]), name);
        const data = await yougileRequest<{ result?: string; url?: string; fullUrl?: string }>("POST", "upload-file", form);
        let check: Record<string, unknown> = { verified: false };
        if (data?.fullUrl) {
          try {
            const r = await axios.get<ArrayBuffer>(data.fullUrl, { responseType: "arraybuffer", timeout: 120000 });
            const got = Buffer.from(r.data);
            check = { verified: got.length === buf.length && sha256(got) === sha256(buf), sizeUploaded: buf.length, sizeDownloaded: got.length };
          } catch (e) {
            check = { verified: false, downloadError: e instanceof Error ? e.message : String(e) };
          }
        }
        return okJson({ ...data, fileName: name, sha256: sha256(buf), ...check });
      } catch (e) { return err(e); }
    }
  );
}
