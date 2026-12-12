import { h } from "preact";
import { CopyButton, I } from "./ui.jsx";
import { hasRole } from "../public/permissions.js";

function detectPlatform(nav) {
  const hint = nav.userAgentData?.platform || nav.platform || "";
  // iPadOS can report a desktop Mac, and Android often reports Linux.
  if (/iPhone|iPad|iPod|Android|CrOS/i.test(hint + " " + nav.userAgent) ||
      (/Mac/i.test(hint) && nav.maxTouchPoints > 1)) return null;
  for (const value of [hint, nav.userAgent]) {
    if (/^Win|Windows/i.test(value)) return "Windows";
    if (/Mac|Darwin/i.test(value)) return "macOS";
    if (/Linux/i.test(value)) return "Linux";
  }
  return null;
}

function Command({ value, name, install = false }) {
  return (
    <div class={"cli-command" + (install ? " cli-install" : "")}>
      <I n="prompt" size={15} />
      <code>{value}</code>
      <CopyButton key={value} value={value} description={"Copy " + name + " command"} />
    </div>
  );
}

function Connect({ user, token }) {
  return (
    <ol class="cli-steps">
      <li>
        <h3>Connect your workspace</h3>
        {token ? (
          <>
            <p>Run the login command. Paste this token when prompted. It’s only shown once.</p>
            <div class="cli-token">
              <code>{token}</code>
              <CopyButton value={token} label="Copy token" />
            </div>
          </>
        ) : (
          <p>
            {(!user || user.demo) && <><a href="/login">Sign in</a> to a private workspace. </>}
            {user && !user.demo && !hasRole(user, "admin")
              ? "Ask a workspace admin for a provider token. "
              : <>In <strong>Providers</strong>, choose <strong>Link provider</strong>, name your machine and select a model harness. </>}
            Run the login command and paste the provider token when prompted.
          </p>
        )}
        <Command name="login" value={"bitbay auth login --url " + location.origin} />
        <p>Check the workspace name with <code>bitbay status</code>.</p>
      </li>
      <li>
        <h3>Run a local provider</h3>
        <p>Install Node.js 22+, Git and your chosen harness. Sign in to the harness or start Ollama, then leave this terminal open to accept tasks.</p>
        <Command name="provider" value="bitbay provider start" />
      </li>
      <li>
        <h3>Follow your agents</h3>
        <p>Open Mission Control in another terminal to see tasks, models and spend. Press <kbd>q</kbd> to exit.</p>
        <Command name="dashboard" value="bitbay mission --watch" />
      </li>
    </ol>
  );
}

export function CliSetup({ platform: [choice, select], token, user, compact }) {
  const detected = detectPlatform(navigator);
  const os = choice || detected;
  const windows = os === "Windows";
  const command = windows
    ? "curl.exe -fsSL " + location.origin + "/install.ps1 | Out-String | Invoke-Expression"
    : "curl -fsSL " + location.origin + "/install.sh | sh";
  const steps = <Connect {...{ user, token }} />;
  return (
    <section class={"cli-setup " + (token ? "dialog-body" : "panel")}>
      <div class="cli-header">
        <h2><I n="terminal" size={20} />{compact ? "Bitbay CLI" : "Install the CLI"}</h2>
        <div class="segmented" role="group" aria-label="Operating system">
          {["macOS", "Linux", "Windows"].map((system) => (
            <button key={system} type="button" class={os === system ? "sel" : ""}
              aria-pressed={os === system} onClick={() => select(system)}>
              {system}
            </button>
          ))}
        </div>
      </div>
      <p aria-live="polite">
        {detected && detected === os ? <strong>{os} detected. </strong> : null}
        {os ? "Run in " + (windows ? "PowerShell" : "Terminal") + " to install or update Bitbay."
          : "Choose the computer you’ll use. This command works in Terminal on macOS and Linux."}
      </p>
      <Command name="install" value={command} install />
      <p class="cli-hint">
        {windows
          ? <>The installer adds <code>%LOCALAPPDATA%\Bitbay\bin</code> to your user PATH.</>
          : <>If the shell can’t find <code>bitbay</code>, run <code>export PATH="$HOME/.local/bin:$PATH"</code>.</>}
        {" "}<a href={windows ? "/install.ps1" : "/install.sh"} download>Download script</a>
      </p>
      {compact ? (
        <details>
          <summary><I n="next" size={15} />Setup instructions</summary>
          {steps}
        </details>
      ) : steps}
    </section>
  );
}
