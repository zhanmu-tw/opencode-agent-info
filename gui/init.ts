import plugin from "@opencode/plugin";
import ui from "@opencode/ui";

interface AgentStatus {
  hostname: string;
  platform: string;
  arch: string;
  release: string;
  cpuModel: string;
  cpuCount: number;
  cpuPercent: number | null;
  memTotalBytes: number;
  memUsedBytes: number;
  memFreeBytes: number;
  memPercent: number;
  loadAverage1Min: number;
  uptimeSeconds: number;
  fetchedAt: string;
}

interface AgentState {
  loading: boolean;
  status: AgentStatus | null;
  fetchError: string | null;
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const changed = ctx.CreateSignal();
  const state: AgentState = { loading: true, status: null, fetchError: null };
  // Local/remote os readings are cheap and need no API, so refresh every
  // second, far more often than the Brave panel, which is bound by a
  // remote API. One second is long enough for os.cpus() time deltas to
  // be meaningful.
  const REFRESH_INTERVAL_SECONDS = 1;

  function formatLocalTime(value: string): string {
    try {
      const date = new Date(value);
      const timestamp = date.getTime();
      if (!Number.isFinite(timestamp)) return value;

      try {
        const I18n = ctx.GetService("I18n");
        const formatted = I18n.Date(timestamp, "monthDayTimeZone");
        if (formatted) return formatted;
      } catch {
        // Older hosts may not expose I18n.Date.
      }

      try {
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const formatted = new Intl.DateTimeFormat(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
          timeZone,
          timeZoneName: "short",
        }).format(date);
        if (formatted) return formatted;
      } catch {
        // The Rune runtime may not provide browser Intl.
      }
    } catch {
      // Keep the original timestamp if date parsing is unavailable.
    }
    return value;
  }

  function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit += 1;
    }
    const text = unit === 0 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "");
    return `${text} ${units[unit]}`;
  }

  function formatUptime(totalSeconds: number): string {
    const seconds = Math.floor(Math.max(0, totalSeconds));
    const days = Math.floor(seconds / 86_400);
    const hours = Math.floor((seconds % 86_400) / 3_600);
    const minutes = Math.floor((seconds % 3_600) / 60);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m`;
    return `${seconds}s`;
  }

  function usageTone(percent: number): "success" | "warning" | "danger" {
    if (percent >= 90) return "danger";
    if (percent >= 70) return "warning";
    return "success";
  }

  // The GUI only ever talks to a server through the RPC. The sampling
  // lives in the server half, so whichever server answers reports its
  // own device: the active one first, then every other connected
  // server, so a session on a remote agent reports the remote device
  // even if the plugin is also installed locally.
  async function tryRpc(options?: { server?: string }): Promise<AgentStatus | null> {
    const res = await Server.RpcAsync("agent-info", "status", {}, options);
    if (!res.ok || !res.json || typeof res.json !== "object") return null;
    // RPC responses are wrapped as { output: <status> }. Unwrap that, and
    // accept a bare status object too in case the host changes shape.
    const payload = res.json as { output?: unknown };
    const status = payload.output && typeof payload.output === "object"
      ? payload.output as AgentStatus
      : res.json as AgentStatus;
    return status;
  }

  async function doRefresh() {
    const targets: Array<{ server?: string }> = [{}];
    try {
      const Servers = ctx.GetService("Servers");
      const list = Servers.List() as Array<{ key: string }>;
      for (const server of list) {
        if (!targets.some((t) => t.server === server.key)) targets.push({ server: server.key });
      }
    } catch {
      // Servers list unavailable: active server only.
    }
    for (const target of targets) {
      try {
        const status = await tryRpc(target);
        if (!status) continue;
        state.status = status;
        state.fetchError = null;
        state.loading = false;
        changed.Fire();
        return;
      } catch {
        // Try the next server.
      }
    }
    state.fetchError = "No connected server has the Agent info plugin";
    state.loading = false;
    changed.Fire();
  }

  let refreshPromise: Promise<void> | null = null;

  function refresh(): Promise<void> {
    // Manual commands and timer ticks must not start overlapping RPC sweeps.
    if (refreshPromise) return refreshPromise;
    refreshPromise = doRefresh().finally(() => {
      refreshPromise = null;
    });
    return refreshPromise;
  }

  const tick = () => {
    void refresh();
    task.delay(REFRESH_INTERVAL_SECONDS, tick);
  };
  task.spawn(refresh);
  task.delay(REFRESH_INTERVAL_SECONDS, tick);

  ctx.AddCommand({
    id: "refresh",
    title: "Agent info: refresh CPU and memory",
    run: () => {
      void refresh();
    },
  });

  ctx.AddSlot({
    id: "agent-info",
    at: "sidebar.section",
    render: (view) => {
      const version = changed.Version();
      return view.Memo("agent-info", `${state.loading}:${state.status?.hostname}:${state.status?.cpuPercent}:${state.status?.memPercent}:${state.status?.memUsedBytes}:${state.status?.fetchedAt}:${state.fetchError}:${version}`, () => {
        if (state.loading && !state.status) {
          return ui.frame({ direction: "col", w: "full", px: 10, py: 8, gap: 4 }, [
            ui.text("Agent info", { size: 12, weight: "semibold", color: "text-muted" }),
            ui.text("Loading…", { size: 12, color: "text-faint" }),
          ]);
        }
        if (state.fetchError) {
          return ui.frame({ direction: "col", w: "full", px: 10, py: 8, gap: 4 }, [
            ui.text("Agent info", { size: 12, weight: "semibold", color: "text-muted" }),
            ui.text(state.fetchError, { size: 12, color: "status-danger" }),
            ui.text("Install the server half on this server.", { size: 11, color: "text-faint" }),
          ]);
        }
        const s = state.status!;
        const cpu = s.cpuPercent;
        return ui.frame(
          { direction: "col", w: "full", px: 10, py: 8, gap: 5 },
          [
            ui.row({ w: "full", align: "center", gap: 6 }, [
              ui.text("Agent info", { size: 12, weight: "semibold", color: "text-muted", grow: 1 }),
              ui.badge({ text: s.hostname, variant: "subtle" }),
            ]),
            ui.row({ w: "full", align: "center", gap: 6 }, [
              ui.text("CPU", { size: 12, weight: "semibold", color: "text-base", grow: 1 }),
              ui.text(cpu === null ? "Sampling…" : `${cpu.toFixed(1)}%`, { size: 14, weight: "semibold", color: "text-base", tabular: true }),
            ]),
            cpu === null
              ? ui.progressBar({ indeterminate: true })
              : ui.progressBar({ value: cpu, max: 100, tone: usageTone(cpu) }),
            ui.text(`${s.cpuModel} · ${s.cpuCount} core${s.cpuCount === 1 ? "" : "s"} · load 1m ${s.loadAverage1Min.toFixed(2)}`, { size: 11, color: "text-faint" }),
            ui.row({ w: "full", align: "center", gap: 6 }, [
              ui.text("Memory", { size: 12, weight: "semibold", color: "text-base", grow: 1 }),
              ui.text(`${s.memPercent.toFixed(1)}%`, { size: 14, weight: "semibold", color: "text-base", tabular: true }),
            ]),
            ui.progressBar({ value: s.memPercent, max: 100, tone: usageTone(s.memPercent) }),
            ui.text(`${formatBytes(s.memUsedBytes)} of ${formatBytes(s.memTotalBytes)} used`, { size: 11, color: "text-faint" }),
            ui.text(`${s.platform} ${s.arch} ${s.release} · up ${formatUptime(s.uptimeSeconds)} · Checked ${formatLocalTime(s.fetchedAt)}`, { size: 11, color: "text-faint" }),
          ],
        );
      });
    },
  });
});
