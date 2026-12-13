import { Buffer } from "node:buffer";
import { byId, check, field, Problem } from "./domain.js";
import {
  boundedBytes,
  ensureRepo,
  exportPack,
  flush,
  importPack,
  indexSkills,
  pkt,
  unpackLines,
  zero,
} from "./git.js";
import { createRepository, newRepoName } from "./operations.js";
import { event, readState, transact } from "./state.js";

function repository(value) {
  const match = /^(?:https:\/\/github\.com\/)?([a-z0-9][a-z0-9-]{0,38})\/([\w.-]{1,104})\/?$/i.exec(
    field(value, "a GitHub repository", 180),
  );
  const name = match?.[2].replace(/\.git$/i, "");
  check(
    name && name.length <= 100 && !/^\.+$/.test(name),
    "Enter owner/repository or its GitHub HTTPS URL.",
  );
  return match[1] + "/" + name;
}

function branchName(value) {
  const name = field(value, "a GitHub branch", 240);
  check(
    !name.startsWith("-") &&
      !name.endsWith(".") &&
      !name.includes("..") &&
      !name.includes("@{") &&
      !/[\x00-\x20\x7f~^:?*[\]\\]/.test(name) &&
      name.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock")),
    "Enter a valid GitHub branch name.",
  );
  return name;
}

function credential(value) {
  if (!value) return "";
  const token = field(value, "a GitHub token", 500);
  check(/^[a-zA-Z0-9_-]{16,500}$/.test(token), "Enter a valid GitHub access token.");
  return token;
}

// Use Git smart HTTP v0 so both sides retain the original signed commit bytes,
// merge parents, file modes and binary objects. Never follow credential redirects.
function gitHub(ctx, remote, token, push = false) {
  const service = push ? "git-receive-pack" : "git-upload-pack";
  const base = "https://github.com/" + remote + ".git/";
  const send = async (body) => {
    const accept = "application/x-" + service + (body ? "-result" : "-advertisement");
    const headers = { Accept: accept, "User-Agent": "git/2.47.0 (Bitbay)" };
    if (body) headers["Content-Type"] = "application/x-" + service + "-request";
    if (token)
      headers.Authorization = "Basic " + Buffer.from("x-access-token:" + token).toString("base64");
    try {
      const res = await (ctx.githubFetch || fetch)(
        base + (body ? service : "info/refs?service=" + service),
        {
          method: body ? "POST" : "GET",
          body,
          headers,
          redirect: "manual",
          signal: AbortSignal.timeout(45000),
        },
      );
      if (!res.ok) {
        await res.body?.cancel();
        if ([401, 403, 404].includes(res.status))
          throw new Problem(
            "Check the GitHub repository and approved access. This action needs Contents " +
              (push ? "read and write" : "read") +
              " access.",
            403,
          );
        if (res.status >= 300 && res.status < 400)
          throw new Problem(
            "GitHub redirected this repository. Use its current owner and name.",
            409,
          );
        throw new Problem("GitHub is unavailable. Try again later.", 502);
      }
      check(
        res.headers.get("content-type")?.split(";")[0] === accept,
        "Unexpected response from GitHub.",
        502,
      );
      return await boundedBytes(res, body && !push ? undefined : 1024 * 1024);
    } catch (e) {
      if (e instanceof Problem) {
        if (e.status === 413)
          throw new Problem("GitHub transfer exceeds Bitbay’s size limit.", 413);
        throw e;
      }
      throw new Problem(
        push && body
          ? "No push confirmation from GitHub. Retry to check the branch."
          : "Could not reach GitHub. Please retry.",
        502,
      );
    }
  };
  return {
    async discover(branch) {
      const bytes = await send();
      const preamble = unpackLines(bytes);
      check(preamble.lines[0] === "# service=" + service, "Invalid GitHub service.", 502);
      const { lines, offset } = unpackLines(bytes.subarray(preamble.offset));
      check(
        preamble.offset + offset === bytes.length && bytes.subarray(-4).equals(flush),
        "Incomplete GitHub branch list.",
        502,
      );
      const caps = lines[0]?.split("\0")[1]?.split(" ") || [];
      if (push) check(caps.includes("report-status"), "GitHub cannot confirm a push.", 502);
      const defaultRef = caps.find((c) => c.startsWith("symref=HEAD:refs/heads/"));
      const name = branchName(
        branch || defaultRef?.slice("symref=HEAD:refs/heads/".length) || "main",
      );
      const ref = "refs/heads/" + name;
      const line = lines.find((l) => l.split("\0")[0].slice(41) === ref);
      const head = line?.slice(0, 40) || null;
      check(!line || (/^[0-9a-f]{40} /.test(line) && head !== zero), "Invalid GitHub branch.", 502);
      return { branch: name, ref, head, caps };
    },
    async pull(storage, repo, target, previous) {
      check(
        target.head,
        "This branch does not exist on GitHub. Choose another branch or push first.",
        404,
      );
      if (target.head === previous) return;
      const options = ["ofs-delta", "no-progress"].filter((c) => target.caps.includes(c));
      const bytes = await send(
        Buffer.concat([
          pkt(["want", target.head, ...options].join(" ") + "\n"),
          flush,
          pkt("done\n"),
        ]),
      );
      const nak = pkt("NAK\n");
      check(
        bytes.subarray(0, nak.length).equals(nak),
        "GitHub could not send this branch. Retry the pull.",
        502,
      );
      return importPack(storage, repo, bytes.subarray(nak.length), target.head, previous);
    },
    async push(target, head, pack) {
      const command = (target.head || zero) + " " + head + " " + target.ref + "\0report-status\n";
      const bytes = await send(Buffer.concat([pkt(command), flush, pack]));
      const { lines } = unpackLines(bytes);
      check(
        lines[0] === "unpack ok" && lines[1] === "ok " + target.ref,
        "GitHub rejected the push. Check for new commits, branch protection or access restrictions.",
        409,
      );
    },
  };
}

function checkMapping(s, id, repo, localBranch) {
  check(!s.integrations?.some((c) => c.id === id), "Integration already exists.", 409);
  check((s.integrations?.length || 0) < 20, "Workspace integration limit reached.");
  check(
    !s.integrations?.some(
      (c) => c.kind === "github" && c.repo === repo && c.localBranch === localBranch,
    ),
    "This Bitbay branch is already linked to GitHub.",
    409,
  );
}

function localHead(repo, branch) {
  check(
    typeof branch === "string" && Object.hasOwn(repo.refs, branch),
    "Choose an existing Bitbay branch.",
  );
  return repo.refs[branch];
}

export async function configureGitHub(ctx, storage, user, b, receipt, id, secrets) {
  const { state } = await readState(storage);
  const prior = state.receipts.find((r) => r.id === receipt);
  if (prior) return { state, result: prior.result };
  if (b.type === "integration.connect") {
    const remote = repository(b.remote);
    const grant = b.flow ? await secrets.authorize() : null;
    const token = grant ? grant.credentials.token : credential(b.token);
    const client = gitHub(ctx, remote, token);
    const importing = !b.repo;
    const repo = importing
      ? newRepoName(state, b.name)
      : byId(state.repos, b.repo, "Repository").id;
    const localBranch = importing ? "main" : b.localBranch || "main";
    checkMapping(state, id, repo, localBranch);
    const review = typeof localBranch === "string" && localBranch.startsWith("runs/");
    if (review) {
      check(token && (!b.branch || b.branch === localBranch),
        "Publish review changes to the matching GitHub review branch only.");
      check(state.runs.some(r => r.repo === repo && r.branch === localBranch && r.head &&
        r.head === localHead(byId(state.repos, repo, "Repository"), localBranch)),
        "Wait for the review commit before linking this branch.", 409);
    }
    const secret = token ? secrets.seal(id, grant ? JSON.stringify(grant.credentials) : token) : null;
    const target = await client.discover(review ? localBranch : b.branch ? branchName(b.branch) : null);
    if (!importing) localHead(await ensureRepo(storage, repo), localBranch);
    if (importing) await client.pull(storage, repo, target);
    return transact(storage, receipt, (s) => {
      grant?.consume(s);
      checkMapping(s, id, repo, localBranch);
      const created = Date.now();
      if (importing)
        createRepository(s, repo, "Imported from " + remote, created, { main: target.head });
      const c = {
        id,
        kind: "github",
        name: "GitHub",
        remote,
        branch: target.branch,
        repo,
        localBranch,
        secret,
        hasToken: !!secret,
        ...(grant && { oauth: true }),
        created,
        head: target.head,
        lastEvent: importing ? created : 0,
        direction: importing ? "pull" : null,
      };
      (s.integrations ||= []).push(c);
      event(
        s,
        "git",
        user.name,
        importing ? "imported from GitHub" : "connected GitHub",
        remote + " · " + target.branch,
        repo,
        repo,
      );
      return { id, repo, head: target.head };
    });
  }

  const c = byId(state.integrations || [], b.id, "Integration");
  check(c.kind === "github", "Choose a GitHub integration.");
  const active = (s) => {
    const current = byId(s.integrations || [], c.id, "Integration");
    check(
      current.kind === "github" && current.created === c.created && current.secret === c.secret,
      "GitHub connection changed. Please retry.",
      409,
    );
    return current;
  };
  if (b.type === "integration.githubToken") {
    const grant = b.flow ? await secrets.authorize() : null;
    const token = grant ? grant.credentials.token : credential(b.token);
    const secret = token ? secrets.seal(c.id, grant ? JSON.stringify(grant.credentials) : token) : null;
    await gitHub(ctx, c.remote, token).discover(c.branch);
    return transact(storage, receipt, (s) => {
      grant?.consume(s);
      Object.assign(active(s), { secret, hasToken: !!secret, oauth: !!grant });
      return { id: c.id };
    });
  }

  const push = b.type === "integration.githubPush";
  // Never let an import replace the commit under review or its approval.
  if (c.localBranch.startsWith("runs/"))
    check(push && c.localBranch === c.branch, "Review branches can only be pushed to their matching GitHub branch.", 403);
  const tip = (s) => localHead(byId(s.repos, c.repo, "Repository"), c.localBranch);
  const previous = tip(state);
  const unchanged = (s) =>
    check(
      tip(s) === previous && previous === b.head,
      "The Bitbay branch changed. Review the latest commit and retry.",
      409,
    );
  unchanged(state);
  check(!push || c.secret, "Connect GitHub with Contents read and write access to push.", 403);
  const token = c.oauth ? (await secrets.refresh(c)).token : c.secret ? secrets.open(c.id, c.secret) : "";
  const client = gitHub(ctx, c.remote, token, push);
  const target = await client.discover(c.branch);
  const head = push ? previous : target.head;
  const changed = target.head !== previous;
  let files;
  if (push && changed) {
    const pack = await exportPack(storage, c.repo, previous, target.head);
    // Never repeat a remote effect inside the workspace's conditional-write retry loop.
    const latest = (await readState(storage)).state;
    active(latest);
    unchanged(latest);
    await client.push(target, previous, pack);
  } else if (!push) {
    files = await client.pull(storage, c.repo, target, previous);
  }
  return transact(storage, receipt, (s) => {
    const connection = active(s);
    if (!push) {
      unchanged(s);
      const repo = byId(s.repos, c.repo, "Repository");
      repo.refs[c.localBranch] = head;
      if (files && repo.skillLibrary && c.localBranch === "main") indexSkills(repo, files);
    }
    connection.lastEvent = Date.now();
    connection.direction = push ? "push" : "pull";
    connection.head = head;
    if (changed)
      event(
        s,
        "git",
        user.name,
        push ? "pushed to GitHub" : "pulled from GitHub",
        c.remote + " · " + c.branch + " · " + head.slice(0, 7),
        c.repo,
        c.repo,
      );
    return { id: c.id, repo: c.repo, head, changed };
  });
}
