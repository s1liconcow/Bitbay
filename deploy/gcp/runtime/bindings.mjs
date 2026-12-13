import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve, sep, extname } from "node:path";
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";

export function objectBinding(client, Bucket) {
  return {
    async get(Key) {
      try {
        const o = await client.send(new GetObjectCommand({ Bucket, Key }));
        return {
          body: o.Body.transformToWebStream(),
          httpEtag: o.ETag,
          size: o.ContentLength,
        };
      } catch (e) {
        if (e.name === "NoSuchKey" || e.name === "NotFound") return null;
        throw e;
      }
    },
    async put(Key, Body, { onlyIf, httpMetadata }) {
      try {
        const o = await client.send(
          new PutObjectCommand({
            Bucket,
            Key,
            Body,
            ContentType: httpMetadata.contentType,
            IfMatch: onlyIf.get("If-Match") || undefined,
            IfNoneMatch: onlyIf.get("If-None-Match") || undefined,
          }),
        );
        return { httpEtag: o.ETag };
      } catch (e) {
        if (
          e.$metadata?.httpStatusCode === 412 ||
          e.name === "ConditionalRequestConflict"
        )
          return null;
        throw e;
      }
    },
  };
}

const mime = {
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".vtt": "text/vtt",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".txt": "text/plain",
};
export function assets(directory) {
  const root = resolve(directory);
  return {
    async fetch(req) {
      const file = resolve(
        root,
        "." + decodeURIComponent(new URL(req.url).pathname),
      );
      if (!file.startsWith(root + sep))
        return new Response(null, { status: 404 });
      try {
        const bytes = await readFile(file);
        return new Response(req.method === "HEAD" ? null : bytes, {
          headers: {
            "Content-Type": mime[extname(file)] || "application/octet-stream",
          },
        });
      } catch (e) {
        if (["ENOENT", "EISDIR", "ENOTDIR"].includes(e.code))
          return new Response(null, { status: 404 });
        throw e;
      }
    },
  };
}

export function metadataToken() {
  let token,
    expires = 0;
  return async () => {
    if (expires > Date.now() + 60000) return token;
    const r = await fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      {
        headers: { "Metadata-Flavor": "Google" },
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!r.ok) throw Error("Runtime service account token unavailable");
    const v = await r.json();
    token = v.access_token;
    expires = Date.now() + v.expires_in * 1000;
    return token;
  };
}

export function cloudBindings(cfg, getToken = metadataToken(), send = fetch) {
  async function google(url, body) {
    const r = await send(url, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + (await getToken()),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90000),
    });
    if (!r.ok)
      throw Error(
        "Google API " + new URL(url).hostname + " returned " + r.status,
      );
    return r.json();
  }
  const parent = `projects/${cfg.PROJECT_ID}/locations/${cfg.REGION}/queues/${cfg.TASK_QUEUE}`;
  return {
    WORK: {
      async sendBatch(messages) {
        await Promise.all(
          messages.map(({ body, delaySeconds }) =>
            google(
              "https://cloudtasks.googleapis.com/v2/" + parent + "/tasks",
              {
                task: {
                  httpRequest: {
                    httpMethod: "POST",
                    url: cfg.TASK_URL + "/tasks/work",
                    headers: { "Content-Type": "application/json" },
                    body: Buffer.from(JSON.stringify(body)).toString("base64"),
                    oidcToken: {
                      serviceAccountEmail: cfg.TASK_IDENTITY,
                      audience: cfg.TASK_URL,
                    },
                  },
                  dispatchDeadline: "600s",
                  ...(delaySeconds
                    ? {
                        scheduleTime: new Date(
                          Date.now() + delaySeconds * 1000,
                        ).toISOString(),
                      }
                    : {}),
                },
              },
            ),
          ),
        );
      },
    },
    AI: {
      async run(model, input) {
        const system = input.messages
          .filter((m) => m.role === "system")
          .map((m) => ({ text: m.content }));
        const contents = input.messages
          .filter((m) => m.role !== "system")
          .map((m) => ({
            role: m.role === "assistant" ? "model" : "user",
            parts:
              typeof m.content === "string"
                ? [{ text: m.content }]
                : m.content.map((p) => {
                    if (p.type === "text") return { text: p.text };
                    const image = /^data:(image\/[\w.+-]+);base64,(.+)$/.exec(
                      p.image_url?.url,
                    );
                    if (!image) throw Error("Unsupported image input");
                    return {
                      inlineData: { mimeType: image[1], data: image[2] },
                    };
                  }),
          }));
        const loc = cfg.VERTEX_LOCATION;
        const host =
          loc === "global"
            ? "aiplatform.googleapis.com"
            : loc + "-aiplatform.googleapis.com";
        const gen = {
          maxOutputTokens: input.max_tokens,
          temperature: input.temperature,
        };
        if (input.response_format) {
          gen.responseMimeType = "application/json";
          const schema = input.response_format.json_schema;
          if (schema)
            system.push({
              text:
                "Respond with JSON matching this schema: " +
                JSON.stringify(schema.schema || schema),
            });
        }
        const v = await google(
          `https://${host}/v1/projects/${cfg.PROJECT_ID}/locations/${loc}/publishers/google/models/${encodeURIComponent(model?.startsWith("gemini-") ? model : cfg.VERTEX_MODEL)}:generateContent`,
          {
            contents,
            generationConfig: gen,
            ...(system.length ? { systemInstruction: { parts: system } } : {}),
          },
        );
        const response = v.candidates?.[0]?.content?.parts
          ?.filter((p) => !p.thought)
          .map((p) => p.text || "")
          .join("");
        if (!response) throw Error("Vertex returned no candidate text");
        return { response, ...(v.usageMetadata ? { usageMetadata: v.usageMetadata } : {}) };
      },
    },
  };
}

export function realtime(base) {
  async function post(path, body) {
    const r = await fetch(base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw Error("Live rooms returned " + r.status);
    return r.status === 204 ? undefined : r.json();
  }
  return {
    LIVE: {
      getByName(id) {
        const root = "/rooms/" + encodeURIComponent(id);
        return {
          fetch: () => new Response(null, { status: 426 }),
          memory: (request) => post(root + "/memory", request),
          changed: () => post(root + "/changed"),
          updateTyping: (channel, thread, user) =>
            post(root + "/typing", { channel, thread, user }),
          readTyping: (channel) => post(root + "/list", { channel }),
        };
      },
    },
    CHIEF_LIMIT: {
      limit: ({ key }) =>
        post("/limit/" + createHash("sha256").update(key).digest("hex")),
    },
  };
}
export function environment(cfg) {
  const client = new S3Client({
    region: "auto",
    endpoint: cfg.R2_ENDPOINT,
    forcePathStyle: true,
    credentials: {
      accessKeyId: cfg.R2_ACCESS_KEY,
      secretAccessKey: cfg.R2_SECRET_KEY,
    },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  if (!cfg.AUTH_SECRET || cfg.AUTH_SECRET.length < 32)
    throw Error("Invalid AUTH_SECRET");
  return {
    HOSTED_MODEL: cfg.VERTEX_MODEL,
    GITHUB_CLIENT_ID: cfg.GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET: cfg.GITHUB_CLIENT_SECRET,
    ORIGIN: cfg.ORIGIN,
    AUTH_SECRET: cfg.AUTH_SECRET,
    SENDER: cfg.SENDER,
    OBJGIT_URL: cfg.OBJGIT_URL,
    OBJGIT_WORKSPACE: cfg.OBJGIT_WORKSPACE,
    OBJGIT_TOKEN: cfg.OBJGIT_TOKEN,
    TRACE_URL: cfg.TRACE_URL,
    TRACE_TOKEN: cfg.TRACE_TOKEN,
    GIT: objectBinding(client, cfg.R2_BUCKET),
    ASSETS: assets("dist/assets"),
    ...cloudBindings(cfg),
    ...realtime(cfg.LIVE_URL),
    EMAIL: {
      async send(m) {
        const r = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + cfg.MAIL_KEY,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            ...m,
            from: m.from.name + " <" + m.from.email + ">",
          }),
          signal: AbortSignal.timeout(12000),
        });
        if (!r.ok)
          throw Error("Verification email delivery failed (" + r.status + ")");
      },
    },
  };
}
