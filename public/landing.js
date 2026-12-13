// A shared board or issue link should resume at its original location after sign-in.
function resumeWorkspaceLink() {
  const destination = new URLSearchParams(location.hash.slice(1));
  if (["project", "view", "issue", "step"].some((key) => destination.has(key)))
    location.replace("/login" + location.hash);
}

resumeWorkspaceLink();
window.addEventListener("hashchange", resumeWorkspaceLink);

const walkthrough = document.querySelector("#walkthrough");
const watch = document.querySelector(".watch-link");
if (watch && walkthrough?.showModal) {
  const video = walkthrough.querySelector("video");
  function openWalkthrough() {
    if (!walkthrough.open) walkthrough.showModal();
    if (video.ended) video.currentTime = 0;
    // A browser may require a second gesture. Native controls stay available.
    video.play().catch(() => {});
  }
  watch.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openWalkthrough();
  });
  walkthrough.addEventListener("close", () => {
    video.pause();
    if (location.hash === "#walkthrough")
      history.replaceState(null, "", location.pathname + location.search);
    watch.focus({ preventScroll: true });
  });
  walkthrough.addEventListener("click", (event) => {
    if (event.target === walkthrough) walkthrough.close();
  });
  const followLink = () => {
    if (location.hash === "#walkthrough" && !walkthrough.open) {
      walkthrough.showModal();
      video.preload = "metadata";
    }
  };
  window.addEventListener("hashchange", followLink);
  followLink();
}

const scenes = [
  {
    phase: "created", status: "Created", duration: 2200,
    event: "Chief of Staff opens BIL-024 from the team’s brief.",
    code: "Queued", design: "Queued",
  },
  {
    phase: "building", status: "In progress", duration: 3000,
    event: "Antigravity attaches the invoice layout for Codex to build.",
    code: "Queued", design: "Queued",
  },
  {
    phase: "review", status: "In review", duration: 3000,
    event: "Codex opens PR #42. Code and design reviews start on the same issue.",
    code: "Reviewing", design: "Reviewing",
  },
  {
    phase: "feedback", status: "Changes requested", duration: 3600,
    event: "Code review passes. Design review asks for a darker invoice total.",
    code: "Approved", design: "Revise contrast",
  },
  {
    phase: "revision", status: "Revised", duration: 3200,
    event: "Antigravity darkens the total. Codex updates the same pull request.",
    code: "Rechecking", design: "Rechecking",
  },
  {
    phase: "approved", status: "Approved", duration: 4000,
    event: "Both reviews approve the revised invoice.",
    code: "Approved", design: "Approved",
  },
];

function startEngineeringLoop(figure) {
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const controls = figure.querySelector(".loop-controls");
  const toggle = controls.querySelector("[data-loop-toggle]");
  const caption = figure.querySelector("[data-loop-event]");
  const arrivals = figure.querySelectorAll("[data-enter]");
  let step = motion.matches ? scenes.length - 1 : 0;
  let playing = !motion.matches;
  let inView = !("IntersectionObserver" in window);
  let timer;

  function schedule() {
    clearTimeout(timer);
    const running = playing && inView && !document.hidden && !walkthrough?.open;
    figure.dataset.running = String(running);
    figure.dataset.playing = String(playing);
    const action = playing ? "Pause animation" : "Play animation";
    toggle.setAttribute("aria-label", action);
    toggle.title = action;
    if (running) timer = setTimeout(advance, scenes[step].duration);
  }

  function render() {
    const scene = scenes[step];
    figure.dataset.phase = scene.phase;
    figure.querySelector("[data-issue-state]").textContent = scene.status;
    figure.querySelector("[data-code-review]").textContent = scene.code;
    figure.querySelector("[data-design-review]").textContent = scene.design;
    const revised = scene.phase === "revision" || scene.phase === "approved";
    figure.querySelector("[data-art-version]").textContent = revised ? "PNG · v2" : "PNG · v1";
    figure.querySelector("[data-pr-state]").textContent = revised ? "Updated" : "Opened";
    for (const node of arrivals)
      node.classList.toggle("upcoming", step < Number(node.dataset.enter));
    caption.setAttribute("aria-live", playing ? "off" : "polite");
    if (caption.textContent !== scene.event) {
      const line = document.createElement("span");
      line.textContent = scene.event;
      caption.replaceChildren(line);
    }
    schedule();
  }

  function advance() {
    step = (step + 1) % scenes.length;
    render();
  }

  toggle.addEventListener("click", () => {
    playing = !playing;
    if (playing && step === scenes.length - 1) step = 0;
    render();
  });
  controls.querySelector("[data-loop-next]").addEventListener("click", () => {
    playing = false;
    advance();
  });
  motion.addEventListener("change", () => {
    if (motion.matches) {
      playing = false;
      step = scenes.length - 1;
      render();
    }
  });
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      schedule();
    }).observe(figure);
  }
  document.addEventListener("visibilitychange", schedule);
  walkthrough?.addEventListener("toggle", schedule);
  render();
  controls.hidden = false;
}

const example = document.querySelector(".engineering-loop");
if (example) startEngineeringLoop(example);
