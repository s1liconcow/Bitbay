import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Button, CopyButton, I } from "./ui.jsx";
import { hasRole } from "../public/permissions.js";
import { releaseRunner } from "../public/rollouts.js";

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

function setupCommand(windows, code) {
  const url = location.origin;
  if (windows) {
    return "& ([scriptblock]::Create((curl.exe -fsSL " + url + "/install.ps1 | Out-String)))" +
      (code ? " -SetupCode '" + code + "'" : "");
  }
  return "curl -fsSL " + url + "/install.sh | " + (code ? "BITBAY_PAIR_CODE=" + code + " " : "") + "sh";
}

export function CliSetup({ platform: [choice, select], pairing, provider, renew, user, onLink, inline }) {
  const detected = detectPlatform(navigator);
  const os = choice || detected;
  const windows = os === "Windows";
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!pairing) return;
    const remaining = pairing.expires - Date.now();
    setExpired(remaining <= 0);
    const timer = setTimeout(() => setExpired(true), Math.max(0, remaining));
    return () => clearTimeout(timer);
  }, [pairing]);
  if (pairing && !provider) {
    return <p class="dialog-body" role="status">This provider has been removed. Link a new provider to continue.</p>;
  }
  if (pairing && !provider.awaitingPairing) {
    return (
      <div class="dialog-body cli-setup" role="status">
        <div class="cli-header">
          <h2><I n={provider.seen ? "done" : "load"} size={20} />{provider.seen ? "Provider connected" : "Signed in"}</h2>
        </div>
        <p>{provider.seen ? provider.name + " has checked in. Leave the terminal open to accept work."
          : "Waiting for " + provider.name + " to connect…"}</p>
      </div>
    );
  }
  if (pairing && (expired || !/^rdc\.[a-z0-9-]+\.[a-z0-9-]+\.[A-Za-z0-9_-]{43}$/.test(pairing.code))) {
    return (
      <div class="dialog-body cli-setup">
        <p role="status">This setup command has expired.</p>
        <Button primary icon="link" onClick={renew}>Create new setup command</Button>
      </div>
    );
  }
  if (pairing && provider.harness === releaseRunner) {
    const command = "echo " + pairing.code + " | node bitbay-release.mjs targets.json --pair " + location.origin;
    return (
      <div class="dialog-body cli-setup">
        <h2>Connect your release runner</h2>
        <p>Use Node.js 22 or newer. Save the <a href="/bitbay-release.mjs" download>release runner</a> and
          your <code>targets.json</code> in a private folder outside the repository. See the{" "}
          <a href="/release-targets.md" target="_blank" rel="noopener">MCP and SSH setup guide</a>.</p>
        <p>Run once in that folder. Keep the command private. It expires in 10 minutes.</p>
        <div class="cli-command cli-install">
          <code>{command}</code>
          <CopyButton value={command} description="Copy setup command" />
        </div>
        <p>Leave the runner online and select the destination under Repositories → Release target.</p>
      </div>
    );
  }
  const command = setupCommand(windows, pairing?.code);
  return (
    <section class={inline ? "cli-setup" : "cli-setup " + (pairing ? "dialog-body" : "panel")}>
      <div class="cli-header">
        <h2><I n="terminal" size={20} />{onLink ? "Bitbay CLI" : "Connect your provider"}</h2>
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
        {detected && detected === os && <strong>{os} detected. </strong>}
        Run in {windows ? "PowerShell" : os ? "Terminal" : "Terminal on macOS or Linux"} to install Bitbay, {pairing ? "sign in automatically" : "sign in"} and start your provider.
      </p>
      <div class="cli-command cli-install">
        <I n="prompt" size={15} />
        <code>{command}</code>
        <CopyButton key={command} value={command} description="Copy setup command" />
      </div>
      {pairing ? (
        <div class="cli-pairing">
          <p><strong>Keep this command private.</strong> It works once and expires in 10 minutes.</p>
          <details>
            <summary>Already at the login prompt?</summary>
            <CopyButton value={pairing.code} label="Copy setup code" />
          </details>
        </div>
      ) : onLink && (user.demo || hasRole(user, "admin")) ? (
        <p>For automatic sign-in, <button type="button" class="cli-link" onClick={onLink}>create a private setup command</button>.</p>
      ) : (
        <p>
          {user
            ? "If prompted, ask a workspace admin for a setup code."
            : <>If prompted, get a setup code from <a href="/app#providers">Providers → Link provider</a>.</>}
        </p>
      )}
      <p class="cli-hint">Requires Git and a configured model harness. Leave the terminal open to run up to four sessions at once by default.</p>
      {!pairing && <p class="cli-hint">Already on Bitbay CLI 0.2.6 or later? Run <code>bitbay upgrade</code> and restart your provider to use the latest version.</p>}
    </section>
  );
}
