import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";
import { TransitionNavLink } from "@/components/transition-nav-link";
import { useTransitionNavigate } from "@/hooks/use-transition-navigate";
import { changePassword, login } from "@/lib/api";
import { getErrorMessage } from "@/lib/get-error-message";
import { queryClient } from "@/lib/query-client";

const INJECTED_STYLES = `
  @keyframes readout-appear {
    from { opacity: 0; transform: translateY(8px) scale(0.95); }
    to   { opacity: 1; transform: translateY(0)   scale(1);    }
  }
  @keyframes dot-pulse {
    0%, 100% { opacity: 1;   }
    50%       { opacity: 0.3; }
  }
  @keyframes login-glow-pulse {
    0%   { opacity: 0.75; transform: translate(-50%, -50%) scale(1);    }
    100% { opacity: 0.9;  transform: translate(-50%, -50%) scale(1.03); }
  }
  @keyframes live-dot {
    0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--primary) 20%, transparent); }
    50%      { box-shadow: 0 0 0 2px transparent; }
  }
  @keyframes terminal-appear {
    from { opacity: 0; transform: translate(-50%, -50%) scale(0.96); }
    to   { opacity: 1; transform: translate(-50%, -50%) scale(1); }
  }
  @keyframes terminal-line {
    from { opacity: 0; transform: translateY(4px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  @keyframes cursor-blink {
    0%, 49% { opacity: 0.8; }
    50%, 100% { opacity: 0; }
  }
  @keyframes tree-line {
    from { opacity: 0; transform: translateX(-6px); }
    to   { opacity: 1; transform: translateX(0); }
  }

  /* ── Layout ───────────────────────────────── */
  .login-page {
    display: grid;
    min-height: 100svh;
    grid-template-columns: 1.2fr 1fr;
  }
  .login-left { display: block; order: -1; }

  @media (max-width: 1023px) {
    .login-page { grid-template-columns: 1fr; }
    .login-left { display: none !important; }
  }
  @media (max-width: 640px) {
    .login-card { padding: 1.75rem !important; }
    .login-form-area { padding: 2rem 1.25rem !important; }
    .login-header { padding: 1rem 1.25rem !important; }
    .login-footer { padding: 0.75rem 1.25rem !important; }
  }
  @media (max-width: 400px) {
    .login-card { padding: 1.5rem !important; }
    .login-form-area { padding: 1.5rem 1rem !important; }
    .login-header { padding: 0.85rem 1rem !important; }
    .login-footer { padding: 0.65rem 1rem !important; }
    .miravo-input { padding: 0.8rem 0.9rem !important; font-size: 1rem !important; }
    .miravo-btn { padding: 0.9rem !important; font-size: 0.95rem !important; }
  }
  @media (max-width: 1023px) {
    .login-form-panel {
      background-image:
        radial-gradient(ellipse 90% 50% at 50% 45%, color-mix(in srgb, var(--primary) 5%, transparent) 0%, transparent 65%),
        radial-gradient(circle, color-mix(in srgb, var(--primary) 6%, transparent) 1px, transparent 1px);
      background-size: auto, 70px 70px;
    }
  }

  /* ── Form elements ────────────────────────── */
  .miravo-input {
    width: 100%;
    padding: 0.7rem 0.9rem;
    background: var(--secondary);
    border: 1px solid color-mix(in srgb, var(--tooltip-border) 45%, transparent);
    border-radius: 4px;
    color: var(--foreground);
    font-family: var(--font-body);
    font-size: 0.88rem;
    outline: none;
    transition: border-color 0.2s, box-shadow 0.2s;
    box-sizing: border-box;
  }
  .miravo-input:focus {
    border-color: color-mix(in srgb, var(--ring) 55%, transparent);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--ring) 15%, transparent);
  }
  .miravo-input::placeholder {
    color: color-mix(in srgb, var(--tooltip-border) 70%, transparent);
  }

  .miravo-btn {
    width: 100%;
    padding: 0.78rem;
    background: var(--primary);
    border: none;
    border-radius: var(--miravo-radius-pill);
    color: var(--primary-foreground);
    font-family: var(--font-heading);
    font-size: 0.88rem;
    font-weight: 700;
    cursor: pointer;
    letter-spacing: -0.01em;
    box-shadow:
      0 0 20px color-mix(in srgb, var(--primary) 15%, transparent),
      0 1px 3px color-mix(in srgb, var(--background) 30%, transparent);
    transition: filter 0.2s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.2s cubic-bezier(0.22, 1, 0.36, 1), transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .miravo-btn:hover:not(:disabled) {
    filter: brightness(1.1);
    box-shadow:
      0 0 30px color-mix(in srgb, var(--primary) 22%, transparent),
      0 2px 8px color-mix(in srgb, var(--background) 40%, transparent);
    transform: translateY(-1px);
  }
  .miravo-btn:active:not(:disabled) { transform: translateY(0); }
  .miravo-btn:disabled { opacity: 0.5; cursor: not-allowed; }

  .miravo-btn-ghost {
    background: transparent;
    border: none;
    font-family: var(--font-body);
    font-size: 0.78rem;
    color: var(--muted-foreground);
    cursor: pointer;
    transition: color 0.2s;
    padding: 0;
    text-decoration: underline;
    text-underline-offset: 3px;
    text-decoration-color: transparent;
  }
  .miravo-btn-ghost:hover {
    color: var(--foreground);
    text-decoration-color: var(--tooltip-border);
  }
`;

function FormField({
  label,
  forId,
  children,
}: {
  label: string;
  forId: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label
        htmlFor={forId}
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: "0.72rem",
          letterSpacing: "0.03em",
          color: "var(--muted-foreground)",
          display: "block",
          marginBottom: "0.5rem",
        }}
      >
        {label}
      </label>
      {children}
    </div>
  );
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <p
      role="alert"
      style={{
        fontSize: "0.82rem",
        color: "var(--destructive)",
        textAlign: "center",
        padding: "0.55rem 0.9rem",
        background: "color-mix(in srgb, var(--destructive) 6%, transparent)",
        border: "1px solid color-mix(in srgb, var(--destructive) 12%, transparent)",
        borderRadius: 4,
        margin: "0 0 1rem",
      }}
    >
      {message}
    </p>
  );
}

function LoginForm({ onChangePassword }: { onChangePassword: (username: string) => void }) {
  const transitionNavigate = useTransitionNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await login(username, password);
      if (res.changePassword) {
        onChangePassword(username);
      } else {
        queryClient.removeQueries({ queryKey: ["bootstrap"] });
        transitionNavigate("/", { replace: true });
      }
    } catch (err) {
      setError(getErrorMessage(err, "Login failed"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <div style={{ marginBottom: "2rem" }}>
        <h1
          style={{
            fontFamily: "var(--font-heading)",
            fontSize: "1.5rem",
            fontWeight: 800,
            color: "var(--foreground)",
            letterSpacing: "-0.035em",
            lineHeight: 1.15,
            margin: 0,
          }}
        >
          Log in
        </h1>
      </div>
      {error && <ErrorBanner message={error} />}
      <div style={{ display: "flex", flexDirection: "column", gap: "1.15rem" }}>
        <FormField label="Username" forId="username">
          <input
            id="username"
            type="text"
            className="miravo-input"
            autoComplete="username"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </FormField>
        <FormField label="Password" forId="password">
          <input
            id="password"
            type="password"
            className="miravo-input"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </FormField>
        <button
          type="submit"
          className="miravo-btn"
          disabled={loading}
          style={{ marginTop: "0.5rem" }}
        >
          {loading ? "Logging in…" : "Log in"}
        </button>
      </div>
    </form>
  );
}

function ChangePasswordForm({ username }: { username: string }) {
  const transitionNavigate = useTransitionNavigate();
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }
    if (newPassword.length < 6) {
      setError("Password must be at least 6 characters");
      return;
    }
    setLoading(true);
    try {
      await changePassword(username, newPassword);
      queryClient.removeQueries({ queryKey: ["bootstrap"] });
      transitionNavigate("/", { replace: true });
    } catch (err) {
      setError(getErrorMessage(err, "Password change failed"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <div style={{ marginBottom: "2rem" }}>
        <h1
          style={{
            fontFamily: "var(--font-heading)",
            fontSize: "1.5rem",
            fontWeight: 800,
            color: "var(--foreground)",
            letterSpacing: "-0.035em",
            lineHeight: 1.15,
            margin: 0,
          }}
        >
          Update password
        </h1>
        <p
          style={{
            fontSize: "0.82rem",
            color: "var(--muted-foreground)",
            marginTop: "0.4rem",
            lineHeight: 1.5,
          }}
        >
          Default password detected.{" "}
          <span style={{ color: "var(--warning)" }}>Please set a new one.</span>
        </p>
      </div>
      {error && <ErrorBanner message={error} />}
      <div style={{ display: "flex", flexDirection: "column", gap: "1.1rem" }}>
        <FormField label="New password" forId="new-password">
          <input
            id="new-password"
            type="password"
            className="miravo-input"
            autoComplete="new-password"
            required
            minLength={6}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
        </FormField>
        <FormField label="Confirm password" forId="confirm-password">
          <input
            id="confirm-password"
            type="password"
            className="miravo-input"
            autoComplete="new-password"
            required
            minLength={6}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
          />
        </FormField>
        <button
          type="submit"
          className="miravo-btn"
          disabled={loading}
          style={{ marginTop: "0.4rem" }}
        >
          {loading ? "Setting password…" : "Set password"}
        </button>
        <div style={{ textAlign: "center", marginTop: "0.15rem" }}>
          <button
            type="button"
            className="miravo-btn-ghost"
            onClick={() => {
              queryClient.removeQueries({ queryKey: ["bootstrap"] });
              transitionNavigate("/", { replace: true });
            }}
          >
            Skip for now
          </button>
        </div>
      </div>
    </form>
  );
}

interface GraphNode {
  x: number;
  y: number;
  bx: number;
  by: number;
  r: number;
  phase: number;
}

interface Connection {
  from: number;
  to: number;
}
interface Particle {
  conn: Connection;
  t: number;
  speed: number;
  alpha: number;
  size: number;
}

function IndustrialCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const c = el.getContext("2d");
    if (!c) return;
    const canvasEl: HTMLCanvasElement = el;
    const ctx: CanvasRenderingContext2D = c;
    const primaryColor = getComputedStyle(document.documentElement)
      .getPropertyValue("--primary")
      .trim();

    const dpr = window.devicePixelRatio || 1;
    let w = 0;
    let h = 0;
    let time = 0;
    let animId = 0;
    let nodes: GraphNode[] = [];
    let connections: Connection[] = [];
    let particles: Particle[] = [];

    function buildGraph() {
      nodes = [];
      connections = [];
      particles = [];
      const count = Math.max(15, Math.floor((w * h) / 35000));
      for (let i = 0; i < count; i++) {
        nodes.push({
          x: 0,
          y: 0,
          bx: 25 + Math.random() * (w - 50),
          by: 25 + Math.random() * (h - 50),
          r: 1 + Math.random() * 1.2,
          phase: Math.random() * Math.PI * 2,
        });
      }
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i];
          const b = nodes[j];
          if (!a || !b) continue;
          if (Math.hypot(a.bx - b.bx, a.by - b.by) < 160 && Math.random() > 0.5)
            connections.push({ from: i, to: j });
        }
      }
    }

    function resize() {
      w = canvasEl.offsetWidth;
      h = canvasEl.offsetHeight;
      canvasEl.width = w * dpr;
      canvasEl.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      buildGraph();
    }

    function draw() {
      time += 0.016;
      ctx.clearRect(0, 0, w, h);

      for (const n of nodes) {
        n.x = n.bx + Math.sin(time * 0.15 + n.phase) * 5;
        n.y = n.by + Math.cos(time * 0.1 + n.phase * 1.3) * 4;
      }

      const active = new Set<number>();
      for (const p of particles) active.add(p.conn.from * 256 + p.conn.to);

      ctx.strokeStyle = primaryColor;
      ctx.lineWidth = 0.5;
      for (const c of connections) {
        const a = nodes[c.from];
        const b = nodes[c.to];
        if (!a || !b) continue;
        ctx.globalAlpha = active.has(c.from * 256 + c.to) ? 0.04 : 0.012;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }

      ctx.fillStyle = primaryColor;
      for (const n of nodes) {
        const p = 0.6 + Math.sin(time * 0.4 + n.phase) * 0.4;
        ctx.globalAlpha = 0.08 * p;
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
        ctx.fill();
      }

      if (Math.random() < 0.03 && connections.length && particles.length < 10) {
        const c = connections[Math.floor(Math.random() * connections.length)];
        if (c)
          particles.push({
            conn: c,
            t: 0,
            speed: 0.002 + Math.random() * 0.003,
            alpha: 0.25 + Math.random() * 0.35,
            size: 1 + Math.random() * 1,
          });
      }
      ctx.fillStyle = primaryColor;
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        if (!p) continue;
        p.t += p.speed;
        if (p.t >= 1) {
          particles.splice(i, 1);
          continue;
        }
        const a = nodes[p.conn.from];
        const b = nodes[p.conn.to];
        if (!a || !b) continue;
        const px = a.x + (b.x - a.x) * p.t;
        const py = a.y + (b.y - a.y) * p.t;
        ctx.globalAlpha = p.alpha * 0.35;
        ctx.beginPath();
        ctx.arc(px, py, p.size, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.globalAlpha = 1;
      animId = requestAnimationFrame(draw);
    }

    const onVis = () => {
      if (document.hidden) {
        cancelAnimationFrame(animId);
      } else {
        animId = requestAnimationFrame(draw);
      }
    };
    let rt: number | undefined;
    const onResize = () => {
      window.clearTimeout(rt);
      rt = window.setTimeout(resize, 250);
    };

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("resize", onResize);
    resize();
    draw();

    return () => {
      cancelAnimationFrame(animId);
      window.clearTimeout(rt);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
    />
  );
}

interface ReadoutEntry {
  path: string;
  base: number;
  range: number;
  decimals: number;
  unit: string;
  style: CSSProperties;
  delay: string;
  displayValue: string;
  flash: boolean;
}

const READOUT_DEFS: ReadonlyArray<{
  readonly path: string;
  readonly base: number;
  readonly range: number;
  readonly decimals: number;
  readonly unit: string;
  readonly style: CSSProperties;
  readonly delay: string;
}> = [
  {
    path: "pump-001/temp",
    base: 87.3,
    range: 5,
    decimals: 1,
    unit: "°C",
    style: { left: "6%", top: "18%" },
    delay: "1.4s",
  },
  {
    path: "comp/pressure",
    base: 4.21,
    range: 0.5,
    decimals: 2,
    unit: "bar",
    style: { right: "5%", top: "12%" },
    delay: "1.7s",
  },
  {
    path: "motor/vibration",
    base: 2.14,
    range: 0.3,
    decimals: 2,
    unit: "mm/s",
    style: { left: "4%", bottom: "18%" },
    delay: "2.0s",
  },
  {
    path: "gen/power",
    base: 482,
    range: 20,
    decimals: 0,
    unit: "kW",
    style: { right: "4%", bottom: "17%" },
    delay: "2.3s",
  },
  {
    path: "boiler/temp",
    base: 312,
    range: 8,
    decimals: 0,
    unit: "°C",
    style: { left: "22%", top: "8%" },
    delay: "2.6s",
  },
  {
    path: "turb/rpm",
    base: 1480,
    range: 30,
    decimals: 0,
    unit: "rpm",
    style: {
      left: 0,
      right: 0,
      marginLeft: "auto",
      marginRight: "auto",
      width: "max-content",
      bottom: "10%",
    },
    delay: "2.9s",
  },
];

function FloatingReadouts() {
  const [entries, setEntries] = useState<ReadoutEntry[]>(() =>
    READOUT_DEFS.map((d) => ({
      ...d,
      displayValue: (d.base + (Math.random() - 0.5) * d.range).toFixed(d.decimals),
      flash: false,
    })),
  );

  useEffect(() => {
    let flashTimer: number | undefined;

    function tick() {
      if (document.hidden) return;
      setEntries((prev) =>
        prev.map((e) => ({
          ...e,
          displayValue: (e.base + (Math.random() - 0.5) * e.range).toFixed(e.decimals),
          flash: true,
        })),
      );
      window.clearTimeout(flashTimer);
      flashTimer = window.setTimeout(() => {
        setEntries((prev) => prev.map((e) => ({ ...e, flash: false })));
      }, 400);
    }

    const intervalId = window.setInterval(tick, 2200);
    return () => {
      window.clearInterval(intervalId);
      window.clearTimeout(flashTimer);
    };
  }, []);

  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 3, pointerEvents: "none" }}>
      {entries.map((e) => (
        <div
          key={e.path}
          style={{
            position: "absolute",
            ...e.style,
            display: "flex",
            alignItems: "center",
            gap: "0.45rem",
            padding: "0.32rem 0.7rem",
            background: "color-mix(in srgb, var(--background) 70%, transparent)",
            backdropFilter: "blur(6px)",
            WebkitBackdropFilter: "blur(6px)",
            border: "1px solid color-mix(in srgb, var(--primary) 8%, transparent)",
            borderRadius: 4,
            fontFamily: "var(--font-mono)",
            fontSize: "0.61rem",
            letterSpacing: "0.02em",
            opacity: 0,
            animation: `readout-appear 0.6s cubic-bezier(0.22,1,0.36,1) ${e.delay} forwards`,
          }}
        >
          <span
            style={{
              width: 4,
              height: 4,
              borderRadius: "50%",
              background: "var(--primary)",
              boxShadow: "0 0 3px color-mix(in srgb, var(--primary) 18%, transparent)",
              animation: "dot-pulse 2.5s ease-in-out infinite",
              flexShrink: 0,
              display: "block",
            }}
          />
          <span style={{ color: "var(--tooltip-border)" }}>{e.path}</span>
          <span
            style={{
              color: e.flash ? "var(--warning)" : "var(--primary)",
              fontWeight: 600,
              minWidth: "3em",
              textAlign: "right",
              transition: "color 0.4s",
            }}
          >
            {e.displayValue}
          </span>
          <span style={{ color: "var(--tooltip-border)", fontSize: "0.54rem" }}>{e.unit}</span>
        </div>
      ))}
    </div>
  );
}

const TERM_CMD = "miravo start --template smart-factory";
const TERM_CMD_NAME_LEN = 6;

type Protocol = "mqtt" | "opcua" | "modbus";

interface UnsLine {
  readonly id: string;
  readonly indent: string;
  readonly label?: string;
  readonly text: string;
  readonly value?: {
    readonly base: number;
    readonly range: number;
    readonly decimals: number;
    readonly unit: string;
  };
  readonly protocol?: Protocol;
}

const UNS_TREE: readonly UnsLine[] = [
  { id: "sf", indent: "", label: "site", text: "smart-factory" },
  { id: "l1", indent: "   ", label: "area", text: "line-1" },
  { id: "p001", indent: "      ", label: "cell", text: "pump-001" },
  {
    id: "p001-t",
    indent: "         ",
    text: "temperature",
    value: { base: 87.3, range: 5, decimals: 1, unit: "°C" },
    protocol: "mqtt",
  },
  {
    id: "p001-p",
    indent: "         ",
    text: "pressure",
    value: { base: 4.21, range: 0.5, decimals: 2, unit: "bar" },
    protocol: "opcua",
  },
  {
    id: "p001-v",
    indent: "         ",
    text: "vibration",
    value: { base: 2.14, range: 0.3, decimals: 2, unit: "mm/s" },
    protocol: "modbus",
  },
  { id: "b002", indent: "      ", label: "cell", text: "boiler-002" },
  {
    id: "b002-t",
    indent: "         ",
    text: "temperature",
    value: { base: 312, range: 8, decimals: 0, unit: "°C" },
    protocol: "mqtt",
  },
  { id: "c003", indent: "      ", label: "cell", text: "comp-003" },
  {
    id: "c003-r",
    indent: "         ",
    text: "rpm",
    value: { base: 1480, range: 30, decimals: 0, unit: "rpm" },
    protocol: "modbus",
  },
  { id: "l2", indent: "   ", label: "area", text: "line-2" },
  { id: "t004", indent: "      ", label: "cell", text: "tank-004" },
  {
    id: "t004-l",
    indent: "         ",
    text: "level",
    value: { base: 72.1, range: 5, decimals: 1, unit: "%" },
    protocol: "mqtt",
  },
  { id: "m005", indent: "      ", label: "cell", text: "motor-005" },
  {
    id: "m005-c",
    indent: "         ",
    text: "current",
    value: { base: 12.4, range: 1.5, decimals: 1, unit: "A" },
    protocol: "opcua",
  },
];

const TAG_NAME_PAD = 14;
const TAG_INDICES = UNS_TREE.flatMap((l, i) => (l.value ? [i] : []));
const COUNTER_THRESHOLD = 4 + UNS_TREE.length;

const TERM_BODY_FS = 0.66;
const TERM_BODY_LH = 1.85;
const TERM_BODY_PANEL_HEIGHT_REM =
  2.1 + COUNTER_THRESHOLD * TERM_BODY_FS * TERM_BODY_LH + (0.6 + 0.55) * TERM_BODY_FS;

interface FaultDef {
  readonly assetId: string;
  readonly name: string;
  readonly event: string;
  readonly resolve: string;
  readonly overrides: ReadonlyArray<{
    readonly tagId: string;
    readonly base: number;
    readonly range: number;
  }>;
}

const FAULT_DEFS: readonly FaultDef[] = [
  {
    assetId: "p001",
    name: "cavitation",
    event: "fault:cavitation on pump-001: pressure drop",
    resolve: "fault:resolved on pump-001: nominal",
    overrides: [
      { tagId: "p001-t", base: 95.2, range: 3 },
      { tagId: "p001-p", base: 1.83, range: 0.3 },
      { tagId: "p001-v", base: 8.71, range: 1.5 },
    ],
  },
  {
    assetId: "c003",
    name: "bearing-wear",
    event: "lifecycle:degraded on comp-003: rpm declining",
    resolve: "lifecycle:restored on comp-003: nominal",
    overrides: [{ tagId: "c003-r", base: 924, range: 40 }],
  },
  {
    assetId: "m005",
    name: "overcurrent",
    event: "fault:overcurrent on motor-005: current spike",
    resolve: "fault:resolved on motor-005: nominal",
    overrides: [{ tagId: "m005-c", base: 24.8, range: 3 }],
  },
];

const TAG_ID_MAP = new Map(UNS_TREE.map((l, i) => [l.id, i] as const));

function MiniTerminal() {
  const [typed, setTyped] = useState(0);
  const [revealed, setRevealed] = useState(0);
  const [values, setValues] = useState<string[]>(() =>
    UNS_TREE.map((l) =>
      l.value
        ? (l.value.base + (Math.random() - 0.5) * l.value.range).toFixed(l.value.decimals)
        : "",
    ),
  );
  const [flashSet, setFlashSet] = useState<Set<number>>(new Set());
  const [activeFault, setActiveFault] = useState<{
    assetId: string;
    name: string;
    indices: Set<number>;
  } | null>(null);
  const [eventLine, setEventLine] = useState("+231 tags streaming");
  const faultIndicesRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const st = { timers: [] as number[], typeInt: 0, liveInt: 0, flashT: 0 };
    const after = (fn: () => void, ms: number) => {
      st.timers.push(window.setTimeout(fn, ms));
    };
    let ci = 0;

    after(() => {
      st.typeInt = window.setInterval(() => {
        ci++;
        setTyped(ci);
        if (ci >= TERM_CMD.length) {
          window.clearInterval(st.typeInt);
          after(() => setRevealed(1), 400);
          after(() => setRevealed(2), 750);
          after(() => setRevealed(3), 1150);
          for (let j = 0; j < UNS_TREE.length; j++) {
            after(() => setRevealed(4 + j), 1300 + j * 110);
          }
          const endMs = 1300 + UNS_TREE.length * 110 + 250;
          after(() => setRevealed(COUNTER_THRESHOLD), endMs);
          after(() => {
            st.liveInt = window.setInterval(() => {
              const n = 2 + Math.floor(Math.random() * 2);
              const safe = TAG_INDICES.filter((idx) => !faultIndicesRef.current.has(idx));
              const picked = [...safe].sort(() => Math.random() - 0.5).slice(0, n);
              const updateSet = new Set(picked);
              setValues((prev) => {
                const next = [...prev];
                for (const idx of updateSet) {
                  const def = UNS_TREE[idx]?.value;
                  if (def)
                    next[idx] = (def.base + (Math.random() - 0.5) * def.range).toFixed(
                      def.decimals,
                    );
                }
                return next;
              });
              setFlashSet(updateSet);
              window.clearTimeout(st.flashT);
              st.flashT = window.setTimeout(() => setFlashSet(new Set()), 350);
            }, 1600);

            let fc = 0;
            const triggerFault = () => {
              const fault = FAULT_DEFS[fc % FAULT_DEFS.length];
              if (!fault) return;
              const indices = new Set(
                fault.overrides
                  .map((o) => TAG_ID_MAP.get(o.tagId))
                  .filter((v): v is number => v !== undefined),
              );

              faultIndicesRef.current = indices;
              setActiveFault({ assetId: fault.assetId, name: fault.name, indices });
              setEventLine(fault.event);
              setValues((prev) => {
                const next = [...prev];
                for (const o of fault.overrides) {
                  const idx = TAG_ID_MAP.get(o.tagId);
                  if (idx !== undefined) {
                    const line = UNS_TREE[idx];
                    next[idx] = (o.base + (Math.random() - 0.5) * o.range).toFixed(
                      line?.value?.decimals ?? 1,
                    );
                  }
                }
                return next;
              });

              after(() => {
                faultIndicesRef.current = new Set();
                setActiveFault(null);
                setEventLine(fault.resolve);
                setValues((prev) => {
                  const next = [...prev];
                  for (const o of fault.overrides) {
                    const idx = TAG_ID_MAP.get(o.tagId);
                    if (idx !== undefined) {
                      const line = UNS_TREE[idx];
                      if (line?.value)
                        next[idx] = (
                          line.value.base +
                          (Math.random() - 0.5) * line.value.range
                        ).toFixed(line.value.decimals);
                    }
                  }
                  return next;
                });

                after(() => {
                  setEventLine("+231 tags streaming");
                  fc++;
                  after(triggerFault, 8000);
                }, 4000);
              }, 10000);
            };

            after(triggerFault, 8000);
          }, endMs + 500);
        }
      }, 32);
    }, 200);

    return () => {
      for (const t of st.timers) window.clearTimeout(t);
      window.clearInterval(st.typeInt);
      window.clearInterval(st.liveInt);
      window.clearTimeout(st.flashT);
    };
  }, []);

  const cmdName = TERM_CMD.slice(0, Math.min(typed, TERM_CMD_NAME_LEN));
  const cmdArgs = typed > TERM_CMD_NAME_LEN ? TERM_CMD.slice(TERM_CMD_NAME_LEN, typed) : "";

  return (
    <div
      style={{
        position: "absolute",
        top: "50%",
        left: "50%",
        transform: "translate(-50%, -50%)",
        zIndex: 5,
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          border: "1px solid color-mix(in srgb, var(--primary) 10%, transparent)",
          borderRadius: 4,
          boxShadow: "none",
          overflow: "hidden",
          width: 540,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "0.5rem 0.85rem",
            background: "color-mix(in srgb, var(--sidebar) 50%, transparent)",
            backdropFilter: "blur(8px)",
            WebkitBackdropFilter: "blur(8px)",
            borderBottom: "1px solid color-mix(in srgb, var(--primary) 6%, transparent)",
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: "#ff5f57",
              opacity: 0.5,
            }}
          />
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: "#febc2e",
              opacity: 0.5,
            }}
          />
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: "#28c840",
              opacity: 0.5,
            }}
          />
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "0.5rem",
              color: "var(--tooltip-foreground)",
              marginLeft: "auto",
              letterSpacing: "0.04em",
              opacity: 0.5,
            }}
          >
            Factory simulator
          </span>
        </div>

        <div
          style={{
            height: `min(${TERM_BODY_PANEL_HEIGHT_REM}rem, calc(100vh - 11rem))`,
            overflowY: "auto",
            overflowX: "hidden",
            background: "color-mix(in srgb, var(--card) 60%, transparent)",
            padding: "1rem 1.25rem 1.1rem",
            fontFamily: "var(--font-mono)",
            fontSize: `${TERM_BODY_FS}rem`,
            lineHeight: TERM_BODY_LH,
            whiteSpace: "pre",
          }}
        >
          <div>
            <span style={{ color: "var(--muted-foreground)" }}>$ </span>
            <span style={{ color: "var(--primary)" }}>{cmdName}</span>
            <span style={{ color: "var(--foreground)", opacity: 0.9 }}>{cmdArgs}</span>
            {typed > 0 && typed < TERM_CMD.length && (
              <span
                style={{
                  display: "inline-block",
                  width: 5,
                  height: 10,
                  background: "var(--primary)",
                  verticalAlign: "text-bottom",
                  marginLeft: 1,
                  animation: "cursor-blink 1s step-end infinite",
                }}
              />
            )}
          </div>

          {revealed >= 1 && (
            <div style={{ opacity: 0, animation: "terminal-line 0.4s ease forwards" }}>
              <span style={{ color: "var(--primary)" }}>✓</span>
              <span style={{ color: "var(--tooltip-foreground)" }}> Loaded </span>
              <span style={{ color: "var(--primary)" }}>smart-factory</span>
              <span style={{ color: "var(--muted-foreground)" }}> · 10 assets · 240 tags</span>
            </div>
          )}

          {revealed >= 2 && (
            <div style={{ opacity: 0, animation: "terminal-line 0.4s ease 0.05s forwards" }}>
              <span style={{ color: "var(--primary)" }}>✓</span>
              <span style={{ color: "var(--tooltip-foreground)" }}> Protocols </span>
              <span style={{ color: "var(--muted-foreground)" }}>
                mqtt :1883 · opcua :4840 · modbus :1502
              </span>
            </div>
          )}

          {revealed >= 3 && (
            <div
              style={{
                opacity: 0,
                animation: "terminal-line 0.3s ease forwards",
                marginTop: "0.6em",
              }}
            />
          )}
          {UNS_TREE.map((line, i) => {
            if (revealed < 4 + i) return null;
            const isTag = !!line.value;
            return (
              <div key={line.id} style={{ opacity: 0, animation: "tree-line 0.3s ease forwards" }}>
                <span style={{ color: "var(--tooltip-border)" }}>{line.indent}</span>
                {isTag && line.value ? (
                  <>
                    <span style={{ color: "var(--muted-foreground)" }}>
                      {line.text.padEnd(TAG_NAME_PAD)}
                    </span>
                    <span
                      style={{
                        color: activeFault?.indices.has(i)
                          ? "var(--destructive)"
                          : flashSet.has(i)
                            ? "var(--primary)"
                            : "var(--foreground)",
                        transition: "color 0.3s",
                      }}
                    >
                      {(values[i] ?? "").padStart(7)}
                    </span>
                    <span style={{ color: "var(--tooltip-border)" }}>
                      {` ${line.value.unit.padEnd(5)}`}
                    </span>
                    {line.protocol && (
                      <span style={{ color: "var(--tooltip-border)" }}>{line.protocol}</span>
                    )}
                  </>
                ) : (
                  <>
                    {line.label && (
                      <span style={{ color: "var(--tooltip-border)" }}>{`${line.label}: `}</span>
                    )}
                    <span style={{ color: "var(--tooltip-foreground)" }}>{line.text}</span>
                    {line.label === "cell" && activeFault?.assetId === line.id && (
                      <span
                        style={{
                          marginLeft: "0.8em",
                          color: "var(--destructive)",
                          fontSize: "0.9em",
                        }}
                      >
                        : {activeFault.name}
                      </span>
                    )}
                  </>
                )}
              </div>
            );
          })}

          {revealed >= COUNTER_THRESHOLD && (
            <div
              style={{
                opacity: 0,
                animation: "terminal-line 0.4s ease forwards",
                marginTop: "0.55em",
                textAlign: "right",
              }}
            >
              <span
                style={{
                  color:
                    eventLine.includes("resolved") || eventLine.includes("restored")
                      ? "var(--muted-foreground)"
                      : eventLine.includes("fault:") || eventLine.includes("lifecycle:")
                        ? "var(--muted-foreground)"
                        : "var(--tooltip-border)",
                  transition: "color 0.4s",
                }}
              >
                {eventLine}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function LoginPage() {
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [pendingUsername, setPendingUsername] = useState("");

  return (
    <>
      <style>{INJECTED_STYLES}</style>
      <div className="login-page">
        <div
          className="login-form-panel"
          style={{
            background: "var(--background)",
            backgroundImage:
              "radial-gradient(circle, color-mix(in srgb, var(--primary) 2.2%, transparent) 1px, transparent 1px)",
            backgroundSize: "70px 70px",
            display: "flex",
            flexDirection: "column",
            position: "relative",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              position: "absolute",
              bottom: -80,
              right: -80,
              width: 400,
              height: 400,
              background:
                "radial-gradient(circle, color-mix(in srgb, var(--primary) 3.5%, transparent) 0%, transparent 65%)",
              pointerEvents: "none",
            }}
          />

          <div
            className="login-header"
            style={{
              padding: "1.25rem 2rem",
              borderBottom: "1px solid var(--secondary)",
              zIndex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <TransitionNavLink
              to="/"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.5rem",
                textDecoration: "none",
              }}
            >
              <span
                style={{
                  display: "flex",
                  width: 32,
                  height: 32,
                  flexShrink: 0,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <img
                  src="/miravo-logo.webp"
                  alt=""
                  width={28}
                  height={28}
                  loading="eager"
                  decoding="async"
                  style={{
                    display: "block",
                    width: "100%",
                    height: "100%",
                    objectFit: "contain",
                    transform: "translateY(1.5px)",
                  }}
                />
              </span>
              <span
                style={{
                  fontFamily: "var(--font-heading)",
                  fontSize: "1.25rem",
                  fontWeight: 600,
                  color: "var(--foreground)",
                  letterSpacing: "-0.025em",
                  lineHeight: 1,
                }}
              >
                Miravo
              </span>
              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: "0.52rem",
                  fontWeight: 600,
                  color: "var(--primary)",
                  background: "color-mix(in srgb, var(--primary) 6%, transparent)",
                  border: "1px solid color-mix(in srgb, var(--primary) 14%, transparent)",
                  padding: "0.2rem 0.5rem",
                  borderRadius: 4,
                  lineHeight: 1,
                  display: "inline-flex",
                  alignItems: "center",
                  alignSelf: "center",
                }}
              >
                Console
              </span>
            </TransitionNavLink>
          </div>

          <div
            className="login-form-area"
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "2.5rem 2rem",
              zIndex: 1,
            }}
          >
            <div style={{ width: "100%", maxWidth: 370 }}>
              <div
                className="login-card"
                style={{
                  position: "relative",
                  background: "var(--card)",
                  border: "1px solid color-mix(in srgb, var(--secondary) 80%, transparent)",
                  borderRadius: 4,
                  overflow: "hidden",
                  padding: "2.25rem",
                }}
              >
                <div
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 14,
                    right: 14,
                    height: 1,
                    background:
                      "linear-gradient(90deg, transparent, color-mix(in srgb, var(--primary) 35%, transparent) 20%, color-mix(in srgb, var(--primary) 35%, transparent) 80%, transparent)",
                  }}
                />

                {showChangePassword ? (
                  <ChangePasswordForm username={pendingUsername} />
                ) : (
                  <LoginForm
                    onChangePassword={(u) => {
                      setPendingUsername(u);
                      setShowChangePassword(true);
                    }}
                  />
                )}
              </div>
            </div>
          </div>

          <div
            className="login-footer"
            style={{
              padding: "0.9rem 2rem",
              borderTop: "1px solid var(--secondary)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              zIndex: 1,
            }}
          >
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: "0.6rem",
                color: "var(--tooltip-border)",
                letterSpacing: "0.04em",
              }}
            >
              Miravo Console
            </span>
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: "0.6rem",
                color: "var(--tooltip-border)",
                letterSpacing: "0.04em",
              }}
            >
              © 2026
            </span>
          </div>
        </div>

        <div
          className="login-left"
          style={{
            position: "relative",
            background: "var(--background)",
            overflow: "hidden",
            borderRight: "1px solid color-mix(in srgb, var(--primary) 8%, transparent)",
          }}
        >
          <div
            style={{
              position: "absolute",
              inset: 0,
              zIndex: 4,
              pointerEvents: "none",
              opacity: 0.025,
              backgroundImage: `url("data:image/svg+xml,%3Csvg viewBox='0 0 256 256' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")`,
              backgroundSize: "200px 200px",
            }}
          />

          <IndustrialCanvas />

          <div
            style={{
              position: "absolute",
              inset: 0,
              zIndex: 1,
              background:
                "radial-gradient(ellipse 75% 70% at 50% 50%, transparent 40%, color-mix(in srgb, var(--background) 55%, transparent) 100%)",
              pointerEvents: "none",
            }}
          />

          <div
            style={{
              position: "absolute",
              top: "50%",
              left: "50%",
              transform: "translate(-50%, -50%)",
              width: 700,
              height: 500,
              background:
                "radial-gradient(ellipse at center, color-mix(in srgb, var(--primary) 1.8%, transparent) 0%, transparent 65%)",
              pointerEvents: "none",
              zIndex: 2,
              animation: "login-glow-pulse 8s ease-in-out infinite alternate",
            }}
          />

          <FloatingReadouts />
          <MiniTerminal />
        </div>
      </div>
    </>
  );
}
