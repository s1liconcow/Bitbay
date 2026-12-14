import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export function secureURL(value) {
  const url = new URL(value);
  if (url.username || url.password ||
      (url.protocol !== "https:" && !(url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))))
    throw Error("Expected HTTPS or loopback.");
  return url;
}

// Substitute entire JSON values only. Untrusted release data never supplies
// tool names, commands, URLs or fragments of a code string.
function expand(value, input) {
  if (Array.isArray(value)) return value.map(v => expand(v, input));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v, input)]));
  if (typeof value !== "string" || !value.startsWith("$")) return value;
  if (!Object.hasOwn(input, value.slice(1))) throw Error("Unknown argument.");
  return input[value.slice(1)];
}

function project(data, fields) {
  if (!fields) return data;
  return Object.fromEntries(Object.entries(fields).map(([key, selector]) => {
    const path = typeof selector === "string" ? selector : selector.path;
    const value = path.split(".").reduce((o, k) =>
      o && Object.hasOwn(o, k) ? o[k] : undefined, data);
    if (value === undefined) throw Error("Missing result field.");
    return [key, typeof selector === "string" ? value : value === selector.equals];
  }));
}

export function validateTarget(t) {
  if (!!t.ssh === !!t.mcp) throw Error("Choose SSH or MCP.");
  if (t.url) {
    const url = secureURL(t.url);
    if (url.protocol !== "https:" || url.search || url.hash)
      throw Error("Expected a public HTTPS URL.");
  }
  if (t.ssh) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(t.ssh.host || "") ||
        !/^\/[a-zA-Z0-9_./-]+$/.test(t.ssh.program))
      throw Error("Use an SSH host alias and absolute program path.");
    return;
  }
  if (t.mcp.url) secureURL(t.mcp.url);
  else if (!isAbsolute(t.mcp.command)) throw Error("Use an absolute MCP command.");
  for (const op of ["stage", "check", ...(t.steps.length ? ["promote"] : []),
    ...(t.rollback ? ["rollback"] : [])]) {
    const tool = t.tools?.[op];
    if (!tool?.name || !tool.arguments) throw Error("Missing MCP operation.");
    const sample = { releaseId: "", commit: "", repo: "", sha256: "", idempotencyKey: "", percent: 0 };
    if (op === "stage") sample.archiveBase64 = "";
    else sample.deploymentId = "";
    expand(tool.arguments, sample);
    const args = JSON.stringify(tool.arguments);
    if (op === "stage" && !/"\$(commit|archiveBase64)"/.test(args))
      throw Error("Stage must use the approved commit or archive.");
    if (op !== "check" && !args.includes('"$idempotencyKey"') && tool.idempotent !== true)
      throw Error("Mutations need a stable key.");
    if (["promote", "rollback"].includes(op) && (!args.includes('"$deploymentId"') ||
        (op === "promote" && t.steps.length > 1 && !args.includes('"$percent"'))))
      throw Error("Promotion must target the candidate and requested traffic.");
  }
}

export async function connectTarget(t, signal) {
  if (t.ssh) return {
    call: (op, input) => ssh(t.ssh, op, input, signal),
    close: async () => {},
  };
  const m = t.mcp;
  const client = new Client({ name: "bitbay-release", version: "1.0.0" });
  const transport = m.url
    ? new StreamableHTTPClientTransport(secureURL(m.url), {
        requestInit: { headers: m.headers, redirect: "error" },
        fetch: (url, init) => fetch(url, { ...init, redirect: "error" }),
      })
    : new StdioClientTransport({
        command: m.command, args: m.args, env: m.env, stderr: "ignore",
      });
  const options = { signal, timeout: 90000 };
  try {
    await client.connect(transport, options);
    const missing = new Set(Object.values(t.tools).map(tool => tool.name));
    let cursor;
    for (let page = 0; page < 20 && missing.size; page++) {
      const result = await client.listTools({ cursor }, options);
      for (const tool of result.tools) missing.delete(tool.name);
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    if (missing.size) throw Error("Required MCP tools are unavailable.");
    return {
      async call(op, input) {
        const tool = t.tools[op];
        const reply = await client.callTool({
          name: tool.name, arguments: expand(tool.arguments, input),
        }, undefined, options);
        if (reply.isError) throw Error("MCP tool failed.");
        if (op === "promote") return;
        const data = reply.structuredContent ?? JSON.parse(reply.content.find(c => c.type === "text").text);
        return project(data, tool.result);
      },
      close: () => client.close(),
    };
  } catch (error) {
    await client.close();
    throw error;
  }
}

function ssh({ host, program }, op, input, signal) {
  // SSH invokes a remote shell. The only two command words are a restricted
  // local path and a fixed operation. All variable data travels over stdin.
  return new Promise((resolve, reject) => {
    const child = spawn("ssh", ["-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
      "-oClearAllForwardings=yes", "-oForwardAgent=no", "--", host, program, op], {
      signal, timeout: 90000, stdio: ["pipe", "pipe", "ignore"],
    });
    let output = "";
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.stdout.setEncoding("utf8").on("data", chunk => {
      output += chunk;
      if (output.length > 65536) child.kill();
    });
    child.on("close", code => {
      try {
        if (code !== 0 || output.length > 65536) throw Error("SSH failed.");
        resolve(JSON.parse(output));
      } catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}
