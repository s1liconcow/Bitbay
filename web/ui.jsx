import { h } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  House,
  ArrowLeft,
  Columns3,
  List,
  PencilRuler,
  Paperclip,
  MoreHorizontal,
  SmilePlus,
  Star,
  Pin,
  Bookmark,
  AtSign,
  Bold,
  Italic,
  Strikethrough,
  ListOrdered,
  CodeXml,
  Tag,
  Keyboard,
  Quote,
  MessageSquareText,
  ArrowUp,
  PlusCircle,
  LockKeyhole,
  Activity,
  ArrowDown,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  AudioWaveform,
  Bell,
  BookOpen,
  Bot,
  Boxes,
  Braces,
  Cable,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Circle,
  CircleDashed,
  CircleDot,
  CirclePlay,
  CirclePlus,
  Clock3,
  Cloud,
  Code2,
  Command,
  Copy,
  CornerDownRight,
  Cpu,
  Database,
  FileCode2,
  FileText,
  Filter,
  Folder,
  GitBranch,
  Github,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  Hash,
  History,
  Inbox,
  Layers3,
  LayoutDashboard,
  Link2,
  ListFilter,
  LoaderCircle,
  Mail,
  RefreshCw,
  Maximize2,
  Menu,
  MessageSquare,
  MessagesSquare,
  Minus,
  Monitor,
  Network,
  PanelLeft,
  Play,
  Plus,
  Radio,
  Search,
  Send,
  Settings2,
  Shield,
  SquareTerminal,
  Terminal,
  TriangleAlert,
  Unplug,
  User,
  Users,
  Waypoints,
  X,
  Zap,
} from "lucide-preact";
const icons = {
  home: House,
  back: ArrowLeft,
  columns: Columns3,
  rows: List,
  design: PencilRuler,
  clip: Paperclip,
  more: MoreHorizontal,
  emoji: SmilePlus,
  star: Star,
  pin: Pin,
  save: Bookmark,
  at: AtSign,
  bold: Bold,
  italic: Italic,
  strike: Strikethrough,
  ordered: ListOrdered,
  codeblock: CodeXml,
  bullet: List,
  tag: Tag,
  keyboard: Keyboard,
  quote: Quote,
  thread: MessageSquareText,
  arrowup: ArrowUp,
  pluscircle: PlusCircle,
  lock: LockKeyhole,
  activity: Activity,
  arrowdown: ArrowDown,
  downleft: ArrowDownLeft,
  right: ArrowRight,
  up: ArrowUpRight,
  wave: AudioWaveform,
  bell: Bell,
  book: BookOpen,
  bot: Bot,
  boxes: Boxes,
  braces: Braces,
  cable: Cable,
  check: Check,
  checks: CheckCheck,
  done: CheckCircle2,
  down: ChevronDown,
  next: ChevronRight,
  swap: ChevronsUpDown,
  circle: Circle,
  backlog: CircleDashed,
  issue: CircleDot,
  playcircle: CirclePlay,
  addcircle: CirclePlus,
  clock: Clock3,
  cloud: Cloud,
  code: Code2,
  command: Command,
  copy: Copy,
  reply: CornerDownRight,
  cpu: Cpu,
  database: Database,
  file: FileCode2,
  text: FileText,
  filter: Filter,
  folder: Folder,
  git: GitBranch,
  github: Github,
  commit: GitCommitHorizontal,
  merge: GitMerge,
  review: GitPullRequest,
  hash: Hash,
  history: History,
  inbox: Inbox,
  layers: Layers3,
  overview: LayoutDashboard,
  link: Link2,
  list: ListFilter,
  load: LoaderCircle,
  mail: Mail,
  refresh: RefreshCw,
  expand: Maximize2,
  menu: Menu,
  chat: MessageSquare,
  channels: MessagesSquare,
  minus: Minus,
  monitor: Monitor,
  network: Network,
  panel: PanelLeft,
  play: Play,
  plus: Plus,
  radio: Radio,
  search: Search,
  send: Send,
  settings: Settings2,
  shield: Shield,
  terminal: SquareTerminal,
  prompt: Terminal,
  warn: TriangleAlert,
  unplug: Unplug,
  user: User,
  users: Users,
  nodes: Waypoints,
  x: X,
  zap: Zap,
};
export function I({ n, size = 16, ...p }) {
  const Icon = icons[n] || Activity;
  return <Icon size={size} strokeWidth={1.65} aria-hidden="true" {...p} class={[p.class, n === "load" ? "activity-spinner" : ""].filter(Boolean).join(" ")} />;
}
export const fmtTime = (t) =>
  new Date(t).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
export function ago(t) {
  const d = Math.max(0, Date.now() - t);
  return d < 60000
    ? "just now"
    : d < 3600000
      ? Math.floor(d / 60000) + "m ago"
      : d < 86400000
        ? Math.floor(d / 3600000) + "h ago"
        : Math.floor(d / 86400000) + "d ago";
}
export const typeInfo = {
  agent: { icon: "terminal", tone: "violet", name: "Agent" },
  issue: { icon: "issue", tone: "amber", name: "Issue" },
  git: { icon: "git", tone: "mint", name: "Git" },
  chat: { icon: "chat", tone: "blue", name: "Chat" },
};
export const stageIcon = (s) =>
  ({
    Backlog: "backlog",
    "In progress": "playcircle",
    "In review": "review",
    Done: "done",
  })[s] || "circle";
export function Pill({ tone = "", children }) {
  return <span class={"pill " + tone}>{children}</span>;
}
export function Button({ icon, children, primary = false, ...props }) {
  return (
    <button class={"btn" + (primary ? " primary" : "")} {...props}>
      {icon && <I n={icon} size={15} />} {children}
    </button>
  );
}
export function CopyButton({ value, label = "Copy", description }) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(""), 2400);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <button
      type="button"
      class="btn small"
      aria-label={description}
      aria-live="polite"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setStatus("Copied");
        } catch {
          setStatus("Copy manually");
        }
      }}
    >
      <I n={status === "Copied" ? "check" : "copy"} size={13} />
      {status || label}
    </button>
  );
}
export function Empty({ icon = "inbox", title, children }) {
  return (
    <div class="empty">
      <span>
        <I n={icon} size={24} />
      </span>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}
export function Avatar({ name = "" }) {
  const a = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("");
  return <span class={"avatar a" + (name.charCodeAt(0) % 5)}>{a}</span>;
}
const pixels = [
  ["0011000", "0011000", "1111110", "0011011", "0111111", "1111000", "0001100"],
  ["0001000", "1001010", "0101011", "1111110", "0011101", "0101010", "0101000"],
  ["0110010", "0110010", "0111110", "1101011", "0111110", "0011000", "0111100"],
];
export function AgentMark({ harness = "" }) {
  const idx = harness.includes("Claude")
    ? 1
    : harness.includes("Ollama")
      ? 2
      : 0;
  return (
    <span class={"agentmark m" + idx} aria-hidden="true">
      <svg viewBox="0 0 9 9" shape-rendering="crispEdges">
        {pixels[idx].flatMap((row, y) =>
          [...row].map((v, x) =>
            v === "1" ? (
              <rect
                key={x + ":" + y}
                x={x + 1}
                y={y + 1}
                width="1"
                height="1"
                fill="currentColor"
              />
            ) : null,
          ),
        )}
      </svg>
    </span>
  );
}
export function Priority({ value }) {
  return (
    <span
      class={"priority p-" + value.toLowerCase()}
      title={value + " priority"}
      aria-label={value + " priority"}
    >
      {value === "Urgent" ? (
        <b>!</b>
      ) : (
        <i>
          <em />
          <em />
          <em />
        </i>
      )}
      {value}
    </span>
  );
}
export function Modal({ title, children, close, wide = false }) {
  const ref = useRef(),
    closeRef = useRef();
  closeRef.current = close;
  useLayoutEffect(() => {
    const previous = document.activeElement,
      dialog = ref.current;
    const selector =
      'button:not([disabled]), [href], input:not([disabled]), textarea, select, [tabindex="0"]';
    const controls = () =>
      [...dialog.querySelectorAll(selector)].filter(
        (e) => e.offsetParent !== null,
      );
    (dialog.querySelector("[data-focus]") || controls()[0])?.focus();
    const handler = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
      }
      if (e.key === "Tab") {
        const a = controls(),
          first = a[0],
          last = a.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", handler);
    return () => {
      document.removeEventListener("keydown", handler);
      previous?.focus?.();
    };
  }, []);
  return (
    <div
      class="overlay"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <section
        class={"modal" + (wide ? " wide" : "")}
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header>
          <h2>{title}</h2>
          <button class="iconbtn" aria-label="Close dialog" onClick={close}>
            <I n="x" />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}
export function Terrain({ values }) {
  const ref = useRef();
  useLayoutEffect(() => {
    const canvas = ref.current;
    const paint = () => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width) return;
      const w = rect.width,
        h = rect.height,
        d = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * d);
      canvas.height = Math.round(h * d);
      const g = canvas.getContext("2d");
      if (!g) return;
      g.scale(d, d);
      const max = Math.max(1, ...values),
        active = values.some((v) => v > 0);
      const smooth = (x) => {
        const u = Math.min(1, Math.max(0, x)) * (values.length - 1),
          a = Math.floor(u),
          f = u - a;
        return (
          ((values[a] || 0) * (1 - f) +
            (values[Math.min(a + 1, values.length - 1)] || 0) * f) /
          max
        );
      };
      function pt(u, v) {
        const shift = 0.125 * (1 - v);
        const x = (u * 1.04 + shift - 0.065) * w;
        const z = 1 - v;
        const beat = smooth(u) * 0.24;
        const mountain = (center, spread, peak) =>
          peak * Math.exp(-((u - center) ** 2) / spread);
        const ridge =
          mountain(0.37 + 0.075 * Math.sin(4 * v), 0.0051, 0.72) +
          mountain(0.57 - 0.06 * v, 0.0029, 0.77) +
          mountain(0.78 + 0.035 * v, 0.0044, 0.45) +
          mountain(0.19 + 0.045 * v, 0.0031, 0.37);
        const cross =
          0.25 + 0.75 * Math.pow(Math.sin(Math.PI * (0.15 + 0.75 * v)), 1.65);
        const ripples =
          (Math.sin(u * 56 + v * 9) * 0.047 +
            Math.sin(22 * u - v * 12) * 0.041 +
            Math.sin(u * 102 + 5 * v) * 0.014) *
          Math.sin(Math.PI * Math.min(1, u * 1.15));
        const height = active
          ? ridge * cross * (0.65 + 0.57 * smooth(u)) + beat + ripples
          : 0;
        return [x, (0.94 - 0.38 * z - height * 0.53) * h];
      }
      const glow = g.createRadialGradient(
        w * 0.52,
        h * 0.56,
        0,
        w * 0.52,
        h * 0.56,
        w * 0.6,
      );
      glow.addColorStop(0, "rgba(40,133,113,.11)");
      glow.addColorStop(1, "rgba(22,35,40,0)");
      g.fillStyle = glow;
      g.fillRect(0, 0, w, h);
      for (let row = 0; row <= 33; row++) {
        const v = row / 33,
          pts = [];
        for (let n = 0; n <= 144; n++) pts.push(pt(n / 144, v));
        g.beginPath();
        pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        g.lineTo(pts.at(-1)[0], h + 2);
        g.lineTo(pts[0][0], h + 2);
        g.closePath();
        g.fillStyle = "rgba(12,28,29,.31)";
        g.fill();
        g.beginPath();
        pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        const grad = g.createLinearGradient(0, 0, w, 0);
        grad.addColorStop(0, "rgba(46,113,107,.05)");
        grad.addColorStop(0.18, "rgba(70,168,146,.48)");
        grad.addColorStop(
          0.48,
          "rgba(125,241,204," + (0.6 + 0.36 * Math.sin(v * Math.PI)) + ")",
        );
        grad.addColorStop(0.76, "rgba(91,194,170,.65)");
        grad.addColorStop(1, "rgba(48,118,110,.10)");
        g.strokeStyle = grad;
        g.lineWidth = 0.9;
        g.stroke();
      }
      for (let col = 0; col <= 80; col++) {
        g.beginPath();
        for (let j = 0; j <= 40; j++) {
          const [x, y] = pt(col / 80, j / 40);
          j ? g.lineTo(x, y) : g.moveTo(x, y);
        }
        g.strokeStyle = "rgba(84,175,154,.19)";
        g.lineWidth = 0.62;
        g.stroke();
      }
    };
    paint();
    const ro = new ResizeObserver(paint);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [values.join(",")]);
  return (
    <canvas class="terrain" ref={ref} aria-label="Wireframe activity signal" />
  );
}
