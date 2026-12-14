import { hasRole, roleLabels, roles, workspacePath } from "./permissions.js";
import { applyDocumentBrand } from "./branding.js";

const $ = (id) => document.getElementById(id);
const screen = document.body.dataset.screen;
const brandName = document.documentElement.dataset.brandName;
const status = $("identity-status");
const canUsePasskeys =
  window.isSecureContext &&
  typeof window.PublicKeyCredential?.parseCreationOptionsFromJSON ===
    "function" &&
  typeof window.PublicKeyCredential?.parseRequestOptionsFromJSON ===
    "function" &&
  typeof window.PublicKeyCredential?.prototype.toJSON === "function";
const unsupported = "Open this page in a browser that supports passkeys.";
let busy = false;
const workspaceId = new URLSearchParams(location.search).get("workspace");
const boardUrl = () => workspacePath("/app", workspaceId) + location.hash;
document.querySelector(".identity-brand").href = workspacePath("/app", workspaceId);
for (const link of $("identity-nav").querySelectorAll("a"))
  link.href = workspacePath(link.getAttribute("href"), workspaceId);

function announce(message = "", error = false) {
  status.textContent = message;
  status.classList.toggle("error", error);
}

async function call(path, body) {
  const response = await fetch(
    workspacePath(path, workspaceId),
    body === undefined
      ? { cache: "no-store" }
      : {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Bitbay-Request": "1",
          },
          body: JSON.stringify(body),
          cache: "no-store",
        },
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && ["account", "access"].includes(screen))
      location.replace(workspacePath("/login", workspaceId));
    throw new Error(data.error ?? "The request could not be completed.");
  }
  return data;
}

function action(button, work) {
  return async (event) => {
    event?.preventDefault();
    if (busy) return;
    busy = true;
    button.disabled = true;
    announce();
    try {
      await work();
    } catch (error) {
      announce(
        error.name === "NotAllowedError"
          ? "Passkey cancelled or unavailable. Try again."
          : error.message,
        true,
      );
    } finally {
      busy = false;
      button.disabled = false;
    }
  };
}

async function webauthn(path, operation, body = {}) {
  if (!canUsePasskeys) throw new Error(unsupported);
  const options = await call(path + "/start", body);
  const credential =
    operation === "create"
      ? await navigator.credentials.create({
          publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
        })
      : await navigator.credentials.get({
          publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
        });
  if (!credential) throw new Error("No passkey was selected.");
  return call(path + "/verify", credential.toJSON());
}

function launchSignIn() {
  const joining = screen === "invite";
  const signup = screen === "signup";
  $("sign-up").hidden = signup || joining;
  $("signup-name-field").hidden = !signup;
  if (signup) {
    $("sign-in-title").textContent = "Create your account";
    $("sign-in-intro").textContent =
      "Verify your email and create a passkey. Then name your workspace and invite your team.";
  }
  const invite = joining
    ? new URLSearchParams(location.hash.slice(1)).get("invite")
    : null;
  $("sign-in").hidden = false;
  const validInvite = !joining || /^[A-Za-z0-9_-]{43}$/.test(invite ?? "");
  document.title =
    (joining ? "Accept invitation" : signup ? "Create account" : "Sign in") +
    " · " + brandName;
  if (joining) {
    $("sign-in-title").textContent = "Join the workspace";
    $("sign-in-intro").textContent = validInvite
      ? "Enter the email address that received this invitation."
      : "This invitation link is incomplete. Ask a workspace admin for a new one.";
  }
  const signIn = $("sign-in-passkey");
  const showEmail = $("show-email");
  const emailForm = $("email-form");
  const codeForm = $("code-form");
  const enroll = $("enroll-passkey");
  if (joining && validInvite) {
    call("/auth/invite/branding", { invite }).then(({ brand }) => {
      applyDocumentBrand(brand);
      const wordmark = document.querySelector(".identity-brand");
      wordmark.querySelector("strong").textContent = brand.name;
      wordmark.querySelector("img").src = brand.mark;
      wordmark.setAttribute("aria-label", brand.name + " home");
      document.title = "Accept invitation · " + brand.name;
    }).catch(() => {});
    call("/api/passkeys")
      .then((account) => {
        const join = $("join-account");
        join.hidden = false;
        join.textContent = "Join as " + account.email;
        join.onclick = action(join, async () => {
          const data = await call("/api/workspace/invitations/accept", {
            invite,
          });
          location.replace(workspacePath("/app", data.workspaceId));
        });
      })
      .catch(() => {});
  }
  signIn.hidden = joining || signup;
  showEmail.hidden = joining || signup;
  signIn.disabled = !canUsePasskeys;
  enroll.disabled = !canUsePasskeys;
  emailForm.hidden = (!joining && !signup) || !validInvite;
  if (!canUsePasskeys) announce(unsupported, true);
  const openEmail = () => {
    codeForm.hidden = true;
    showEmail.hidden = true;
    emailForm.hidden = false;
    $("email").focus();
    announce(canUsePasskeys ? "" : unsupported);
  };
  showEmail.onclick = openEmail;
  $("change-email").onclick = openEmail;
  signIn.onclick = action(signIn, async () => {
    await webauthn("/auth/passkey", "get");
    location.replace(boardUrl());
  });
  emailForm.onsubmit = action(
    emailForm.querySelector('[type="submit"]'),
    async () => {
      await call("/auth/email/start", {
        email: $("email").value,
        ...(joining ? { invite } : {}),
        ...(signup ? { signup: true, name: $("signup-name").value } : {}),
      });
      emailForm.hidden = true;
      codeForm.hidden = false;
      $("code").value = "";
      $("code").focus();
      announce(
        signup
          ? "Check your email for an eight-digit code."
          : "If this address has access, an eight-digit code is on its way.",
      );
    },
  );
  codeForm.onsubmit = action(
    codeForm.querySelector('[type="submit"]'),
    async () => {
      const data = await call("/auth/email/verify", { code: $("code").value });
      codeForm.hidden = true;
      signIn.hidden = true;
      $("enroll").hidden = false;
      $("replace-option").hidden = !data.replace;
      enroll.focus();
      if (!canUsePasskeys) announce(unsupported, true);
    },
  );
  enroll.onclick = action(enroll, async () => {
    await webauthn("/auth/enroll", "create", {
      replace: $("replace-key").checked,
    });
    location.replace(joining || signup ? "/app" : boardUrl());
  });
}

const formatDate = (value) =>
  new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

function element(tag, value = "", className = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = value;
  return node;
}

function button(label, work) {
  const btn = element("button", label, "btn small");
  btn.type = "button";
  btn.onclick = action(btn, work);
  return btn;
}

function listRow(title, description, actions = []) {
  const row = element("div", "", "identity-row");
  const label = element("div");
  label.append(element("strong", title), element("small", description));
  row.append(label);
  if (actions.length) {
    const controls = element("div", "", "identity-row-actions");
    controls.append(...actions);
    row.append(controls);
  }
  return row;
}

async function loadAccount() {
  document.title = "Your account · " + brandName;
  const info = await call("/api/passkeys");
  $("account-email").textContent = info.role ? `${info.email} · ${roleLabels[info.role]}` : info.email;
  const username = $("profile-name");
  username.value = info.name;
  $("profile-form").onsubmit = action($("save-profile"), async () => {
    const saved = await call("/auth/profile", { name: username.value });
    username.value = saved.name;
    announce("Username saved.");
  });
  $("passkey-note").textContent = !canUsePasskeys
    ? unsupported
    : !info.canManage
      ? "Sign out and sign in again to manage passkeys."
      : "Add a passkey on another device so you have a backup.";
  const add = $("add-passkey");
  add.hidden = !canUsePasskeys || !info.canManage || info.passkeys.length >= 10;
  add.onclick = action(add, async () => {
    await webauthn("/api/passkeys/register", "create");
    await loadAccount();
    announce("Passkey added.");
  });
  const signOut = $("sign-out");
  signOut.onclick = action(signOut, async () => {
    await call("/auth/logout", {});
    location.replace("/");
  });
  $("passkeys").replaceChildren(
    ...info.passkeys.map((key) => {
      const remove =
        info.canManage && info.passkeys.length > 1
          ? [
              button("Remove", async () => {
                if (
                  !window.confirm(
                    "Remove this passkey and sign out sessions that used it?",
                  )
                )
                  return;
                const data = await call("/api/passkeys/remove", { id: key.id });
                if (data.signedOut) location.replace("/login");
                else {
                  await loadAccount();
                  announce("Passkey removed.");
                }
              }),
            ]
          : [];
      return listRow(
        key.current ? "Current passkey" : "Passkey",
        `Added ${formatDate(key.created)}${key.lastUsed ? " · Last used " + formatDate(key.lastUsed) : ""}`,
        remove,
      );
    }),
  );
  $("account").hidden = false;
}

function choice(value, text) {
  const option = element("option", text);
  option.value = value;
  return option;
}

function memberRow(member, access) {
  const allowed =
    hasRole(access, "admin") &&
    (access.role === "owner" || member.role !== "owner");
  const controls = [];
  if (allowed) {
    const select = element("select", "", "control");
    select.setAttribute("aria-label", `Role for ${member.name}`);
    select.append(
      ...roles
        .filter((role) => access.role === "owner" || role !== "owner")
        .map((role) => choice(role, roleLabels[role])),
    );
    select.value = member.role;
    controls.push(
      select,
      button("Save role", async () => {
        if (select.value === member.role) return;
        await call("/api/workspace/members/role", {
          id: member.id,
          role: select.value,
        });
        await loadAccess();
        announce("Role updated.");
      }),
      button("Remove", async () => {
        if (!window.confirm(`Remove ${member.name} from the workspace?`))
          return;
        const result = await call("/api/workspace/members/remove", {
          id: member.id,
        });
        if (result.signedOut) location.replace("/login");
        else {
          await loadAccess();
          announce("Member removed.");
        }
      }),
    );
  }
  return listRow(
    member.name + (member.id === access.memberId ? " (you)" : ""),
    [member.email, roleLabels[member.role]].filter(Boolean).join(" · "),
    controls,
  );
}

async function loadAccess() {
  document.title = "Members and access · " + brandName;
  const access = await call("/api/workspace/access");
  const admin = hasRole(access, "admin");
  $("your-role").textContent =
    `${access.workspace} · ${roleLabels[access.role]}`;
  $("workspace-members").replaceChildren(
    ...access.members.map((member) => memberRow(member, access)),
  );
  for (const id of ["invitation-section", "pending-section", "access-history"])
    $(id).hidden = !admin;
  if (admin) {
    const form = $("invite-form");
    const select = form.elements.memberId;
    $("prior-member-field").hidden = access.priorMembers.length === 0;
    select.replaceChildren(
      choice("", "Create a new identity"),
      ...access.priorMembers.map(({ id, name }) =>
        choice(id, `${name} (${id})`),
      ),
    );
    form.onsubmit = action(form.querySelector('[type="submit"]'), async () => {
      const invitation = await call(
        "/api/workspace/invitations",
        Object.fromEntries(new FormData(form)),
      );
      form.reset();
      $("invitation-link").value = invitation.acceptUrl;
      $("invitation-result").hidden = false;
      $("invitation-result").dataset.inviteId = invitation.id;
      await loadAccess();
      announce(
        invitation.delivery === "queued"
          ? "Invitation queued for delivery."
          : "Email delivery failed. You can copy and share the invitation link.",
      );
    });
    const copy = $("copy-invite");
    copy.onclick = action(copy, async () => {
      const input = $("invitation-link");
      try {
        await navigator.clipboard.writeText(input.value);
        announce("Invitation link copied.");
      } catch {
        input.select();
        announce("Copy the selected invitation link.");
      }
    });
    $("pending-invites").replaceChildren(
      ...(access.invitations.length
        ? access.invitations.map((invite) =>
            listRow(
              invite.email,
              `${roleLabels[invite.role]} · Expires ${formatDate(invite.expires)}`,
              [
                button("Revoke", async () => {
                  if (
                    !window.confirm(
                      `Revoke the invitation for ${invite.email}?`,
                    )
                  )
                    return;
                  await call("/api/workspace/invitations/revoke", {
                    id: invite.id,
                  });
                  if ($("invitation-result").dataset.inviteId === invite.id)
                    $("invitation-result").hidden = true;
                  await loadAccess();
                  announce("Invitation revoked.");
                }),
              ],
            ),
          )
        : [element("p", "No pending invitations.")]),
    );
    $("access-events").replaceChildren(
      ...(access.events.length
        ? access.events.map((event) =>
            listRow(
              event.action,
              `${event.actor} · ${event.subject} · ${formatDate(event.at)}`,
            ),
          )
        : [element("p", "No access changes yet.")]),
    );
  }
  $("workspace-access").hidden = false;
}

if (["login", "signup", "invite"].includes(screen)) launchSignIn();
else {
  $("identity-nav").hidden = false;
  (screen === "account" ? loadAccount() : loadAccess()).catch((error) =>
    announce(error.message, true),
  );
}
