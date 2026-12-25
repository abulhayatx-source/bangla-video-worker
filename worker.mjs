import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import express from "express";
import ffmpegPath from "ffmpeg-static";

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.PORT || 9090);
const WORKER_SECRET = process.env.WORKER_SECRET || "";
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const SUPABASE_BUCKET = process.env.SUPABASE_BUCKET || "bangla-dub-vault";
const WORK_DIR = path.resolve("/tmp/worker");
fs.mkdirSync(WORK_DIR, { recursive: true });

const rm = (p) => { try { if (p && fs.existsSync(p)) fs.unlinkSync(p); } catch {} };

async function download(url, ext) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download ${res.status}: ${url}`);
  const p = path.join(WORK_DIR, `${crypto.randomUUID()}${ext}`);
  fs.writeFileSync(p, Buffer.from(await res.arrayBuffer()));
  return p;
}

async function upload(localPath, outName) {
  const endpoint = `${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/renders/${outName}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      "Content-Type": "video/mp4",
      "x-upsert": "true",
    },
    body: fs.readFileSync(localPath),
  });
  if (!res.ok) throw new Error(`Upload ${res.status}: ${await res.text()}`);
  return `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_BUCKET}/renders/${outName}`;
}

const app = express();
app.use(express.json({ limit: "25mb" }));

app.post("/job", async (req, res) => {
  if (WORKER_SECRET && req.headers.authorization !== `Bearer ${WORKER_SECRET}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { action, payload } = req.body || {};
  const temp = [];
  try {
    const outName = path.basename(payload.outputName || `${action}_${Date.now()}.mp4`);
    const outPath = path.join(WORK_DIR, outName);

    if (action === "trim") {
      const vid = await download(payload.videoSource, ".mp4"); temp.push(vid);
      await execFileAsync(ffmpegPath, ["-y", "-ss", String(payload.startSec), "-t", String(payload.durationSec), "-i", vid, "-c", "copy", outPath]);
    } else if (action === "blur_logo") {
      const vid = await download(payload.videoSource, ".mp4"); temp.push(vid);
      const filter = `[0:v]crop=${payload.w}:${payload.h}:${payload.x}:${payload.y},boxblur=16:2[fg];[0:v][fg]overlay=${payload.x}:${payload.y}`;
      await execFileAsync(ffmpegPath, ["-y", "-i", vid, "-filter_complex", filter, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "copy", outPath]);
    } else if (action === "burn_srt") {
      const vid = await download(payload.videoSource, ".mp4"); temp.push(vid);
      const srt = await download(payload.srtSource, ".srt"); temp.push(srt);
      await execFileAsync(ffmpegPath, ["-y", "-i", vid, "-vf", `subtitles=${srt}`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "copy", outPath]);
    } else if (action === "concat") {
      const files = [];
      for (const u of payload.videoSources) { const f = await download(u, ".mp4"); temp.push(f); files.push(f); }
      const list = path.join(WORK_DIR, `list_${Date.now()}.txt`); temp.push(list);
      fs.writeFileSync(list, files.map((f) => `file '${f}'`).join("\n"));
      await execFileAsync(ffmpegPath, ["-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", outPath]);
    } else {
      return res.status(400).json({ error: `Unknown action: ${action}` });
    }

    const url = await upload(outPath, outName);
    temp.push(outPath);
    temp.forEach(rm);
    res.json({ ok: true, file: outName, url });
  } catch (err) {
    temp.forEach(rm);
    res.status(500).json({ error: String(err?.message || err) });
  }
});

app.listen(PORT, () => console.log(`Video worker listening on :${PORT}`));
