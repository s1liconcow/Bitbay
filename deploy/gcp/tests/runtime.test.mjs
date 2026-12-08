import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { cloudBindings, objectBinding } from "../runtime/bindings.mjs";
import { gateway } from "../runtime/gateway.mjs";
import { appServer } from "../runtime/server.mjs";

async function listen(t, instance) {
  instance.listen(0, "127.0.0.1");
  await once(instance, "listening");
  t.after(() => {
    instance.closeAllConnections();
    instance.close();
  });
  return "http://127.0.0.1:" + instance.address().port;
}

test("R2 adapter preserves quoted ETags, conditional writes and missing keys", async () => {
  let sent,
    reply = { ETag: '"initial"' };
  const client = {
    async send(command) {
      sent = command.input;
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  const bucket = objectBinding(client, "application");
  const key = "workspaces/qa/workspace.json";
  const put = (headers) =>
    bucket.put(key, "{}", {
      onlyIf: new Headers(headers),
      httpMetadata: { contentType: "application/json" },
    });
  assert.deepEqual(await put({ "If-None-Match": "*" }), {
    httpEtag: '"initial"',
  });
  assert.deepEqual(sent, {
    Bucket: "application",
    Key: key,
    Body: "{}",
    ContentType: "application/json",
    IfNoneMatch: "*",
    IfMatch: undefined,
  });
  await put({ "If-Match": '"initial"' });
  assert.equal(sent.IfMatch, '"initial"');
  reply = Object.assign(new Error(), { $metadata: { httpStatusCode: 412 } });
  assert.equal(await put({ "If-Match": '"initial"' }), null);
  reply = {
    Body: { transformToWebStream: () => new Response("value").body },
    ETag: '"updated"',
    ContentLength: 5,
  };
  const found = await bucket.get(key);
  assert.equal(await new Response(found.body).text(), "value");
  assert.equal(found.httpEtag, '"updated"');
  assert.equal(found.size, 5);
  reply = Object.assign(new Error(), { name: "NoSuchKey" });
  assert.equal(await bucket.get(key), null);
  reply = new Error("connection refused");
  await assert.rejects(bucket.get(key), /connection refused/);
  await assert.rejects(put({}), /connection refused/);
});

test("Cloud Tasks dispatches OIDC-authenticated work with its scheduled delay", async () => {
  let work;
  const cfg = {
    PROJECT_ID: "qa-project",
    REGION: "us-central1",
    TASK_QUEUE: "jobs",
    TASK_URL: "https://worker.example",
    TASK_IDENTITY: "dispatch@example.test",
  };
  const bindings = cloudBindings(
    cfg,
    async () => "test-token",
    async (url, options) => {
      assert.equal(
        url,
        "https://cloudtasks.googleapis.com/v2/projects/qa-project/locations/us-central1/queues/jobs/tasks",
      );
      assert.equal(options.headers.Authorization, "Bearer test-token");
      work = JSON.parse(options.body).task;
      return Response.json({});
    },
  );
  const body = { tenant: "workspace", key: "release" };
  const before = Date.now();
  await bindings.WORK.sendBatch([{ body, delaySeconds: 90 }]);
  assert.equal(work.httpRequest.url, cfg.TASK_URL + "/tasks/work");
  assert.equal(work.httpRequest.httpMethod, "POST");
  assert.deepEqual(work.httpRequest.oidcToken, {
    serviceAccountEmail: cfg.TASK_IDENTITY,
    audience: cfg.TASK_URL,
  });
  assert.deepEqual(
    JSON.parse(Buffer.from(work.httpRequest.body, "base64")),
    body,
  );
  assert.ok(
    Date.parse(work.scheduleTime) >= before + 90000 &&
      Date.parse(work.scheduleTime) <= Date.now() + 90000,
  );
  assert.equal(work.dispatchDeadline, "600s");
});

test("Vertex preserves role, output schema, and screenshot parts for hosted reviewers", async () => {
  let submitted;
  const bindings = cloudBindings(
    {
      PROJECT_ID: "qa-project",
      VERTEX_MODEL: "model",
      VERTEX_LOCATION: "global",
    },
    async () => "test-token",
    async (url, options) => {
      assert.equal(
        url,
        "https://aiplatform.googleapis.com/v1/projects/qa-project/locations/global/publishers/google/models/model:generateContent",
      );
      submitted = JSON.parse(options.body);
      return Response.json({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: "internal" },
                { text: '{"ok":true}' },
              ],
            },
          },
        ],
      });
    },
  );
  const response = await bindings.AI.run("review", {
    messages: [
      { role: "system", content: "Review this change." },
      { role: "assistant", content: "Ready" },
      {
        role: "user",
        content: [
          { type: "text", text: "Screenshot" },
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,aW1hZ2U=" },
          },
        ],
      },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { schema: { type: "object", required: ["ok"] } },
    },
    max_tokens: 300,
    temperature: 0.1,
  });
  assert.equal(
    submitted.systemInstruction.parts[0].text,
    "Review this change.",
  );
  assert.match(
    submitted.systemInstruction.parts[1].text,
    /"required":\["ok"\]/,
  );
  assert.equal(submitted.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(submitted.contents, [
    { role: "model", parts: [{ text: "Ready" }] },
    {
      role: "user",
      parts: [
        { text: "Screenshot" },
        { inlineData: { mimeType: "image/png", data: "aW1hZ2U=" } },
      ],
    },
  ]);
  assert.deepEqual(response, { response: '{"ok":true}' });
});

test("gateway authenticates scoped streams and forwards exact range, body and idempotency headers", async (t) => {
  const token = "test-bearer-".repeat(4),
    headers = { Authorization: "Bearer " + token };
  const path = "/v1/objects/runs/unit-test/run-one";
  const received = [];
  const upstream = await listen(
    t,
    http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      received.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      });
      if (req.method === "GET") {
        res.writeHead(206, { "Content-Range": "bytes 3-6/7" }).end("test");
      } else res.writeHead(201).end("receipt");
    }),
  );
  const base = await listen(t, gateway({ upstream, token }));
  assert.equal((await fetch(base + "/healthz")).status, 200);
  assert.equal((await fetch(base + path)).status, 401);
  assert.equal(
    (await fetch(base + path, { headers: { Authorization: "Bearer wrong" } }))
      .status,
    401,
  );
  assert.equal(
    (await fetch(base + "/v1/objects/elsewhere", { headers })).status,
    404,
  );
  assert.equal(
    (await fetch(base + path, { method: "DELETE", headers })).status,
    405,
  );
  assert.equal(received.length, 0);
  const text = "utf8 — 💡\n";
  const put = await fetch(base + path, {
    method: "POST",
    headers: {
      ...headers,
      "Idempotency-Key": "event-1",
      "Content-Type": "application/x-ndjson",
    },
    body: text,
  });
  assert.equal(put.status, 201);
  assert.equal(await put.text(), "receipt");
  const get = await fetch(base + path, {
    headers: { ...headers, Range: "bytes=3-6" },
  });
  assert.equal(get.status, 206);
  assert.equal(get.headers.get("content-range"), "bytes 3-6/7");
  assert.equal(get.headers.get("cache-control"), "private, no-store");
  assert.equal(await get.text(), "test");
  assert.equal(received[0].url, path);
  assert.equal(received[0].body, text);
  assert.equal(received[0].headers["idempotency-key"], "event-1");
  assert.equal(received[1].headers.range, "bytes=3-6");
  assert.ok(
    received.every((r) => r.headers.authorization === headers.Authorization),
  );
});

test("web and work services expose their designated routes", async (t) => {
  const env = { ORIGIN: "http://unit.test" };
  const web = await listen(t, appServer({ role: "web", env }));
  const work = await listen(t, appServer({ role: "work", env }));
  for (const base of [web, work])
    assert.equal((await fetch(base + "/healthz")).status, 200);
  assert.equal(
    (await fetch(web + "/tasks/work", { method: "POST" })).status,
    404,
  );
  assert.equal((await fetch(work + "/api/state")).status, 404);
  assert.equal(
    (
      await fetch(work + "/tasks/work", {
        method: "POST",
        body: JSON.stringify({ tenant: "bogus", key: "work" }),
        headers: { "Content-Type": "application/json" },
      })
    ).status,
    400,
  );
});
