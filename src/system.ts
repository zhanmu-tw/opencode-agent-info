// System (device) usage for the machine the OpenCode server process runs
// on. All readings come from node:os, so when the GUI is attached to a
// remote agent, the RPC is served by that agent and the panel reports the
// remote device, not the device running the GUI.
//
// CPU utilisation needs two samples: os.cpus() reports cumulative CPU
// times since boot, so a percentage is the busy-time delta between the
// previous and current sample divided by the total-time delta. The
// sampler therefore primes itself with a short extra sample on its very
// first call, and reuses the previous sample on every later call, so
// steady-state polls report the interval since the previous poll.
// Memory needs only one reading: free / total at this instant.

import { cpus as osCpus, totalmem as osTotalmem, freemem as osFreemem, hostname as osHostname, platform as osPlatform, arch as osArch, release as osRelease, loadavg as osLoadavg, uptime as osUptime } from "node:os";

export interface CpuTimes {
  user: number;
  nice: number;
  sys: number;
  idle: number;
  irq: number;
  // Linux-only extras reported by some hosts; Node's CpuInfo omits them.
  sirq?: number;
  iowait?: number;
}

export interface CpuInfoLike {
  model: string;
  times: CpuTimes;
}

export interface OsApi {
  cpus(): CpuInfoLike[];
  totalmem(): number;
  freemem(): number;
  hostname(): string;
  platform(): string;
  arch(): string;
  release(): string;
  loadavg(): number[];
  uptime(): number;
}

const defaultOs: OsApi = {
  cpus: osCpus,
  totalmem: osTotalmem,
  freemem: osFreemem,
  hostname: osHostname,
  platform: osPlatform,
  arch: osArch,
  release: osRelease,
  loadavg: osLoadavg,
  uptime: osUptime,
};

export interface SystemSnapshot {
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

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function safeNumber(value: number | undefined, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function safeString(fn: () => string, fallback: string): string {
  try {
    const value = fn();
    return typeof value === "string" && value ? value : fallback;
  } catch {
    return fallback;
  }
}

function cpuTimesOf(info: CpuInfoLike[]): CpuTimes[] {
  try {
    return info.map((core) => ({
      user: safeNumber(core.times?.user),
      nice: safeNumber(core.times?.nice),
      sys: safeNumber(core.times?.sys),
      idle: safeNumber(core.times?.idle),
      irq: safeNumber(core.times?.irq),
      sirq: safeNumber(core.times?.sirq),
      iowait: safeNumber(core.times?.iowait),
    }));
  } catch {
    return [];
  }
}

/** Sum of all fields, and of idle + iowait (waiting on I/O is not busy work). */
function aggregate(times: CpuTimes[]): { total: number; idle: number } {
  let total = 0;
  let idle = 0;
  for (const t of times) {
    total += t.user + t.nice + t.sys + t.idle + t.irq + (t.sirq ?? 0) + (t.iowait ?? 0);
    idle += t.idle + (t.iowait ?? 0);
  }
  return { total, idle };
}

/**
 * Busy percentage between two samples, summed over all cores. Returns
 * null when there is no previous sample, the core count changed, or no
 * time elapsed, so callers can show "sampling" instead of a fake 0%.
 */
export function computeCpuPercent(previous: CpuTimes[] | null, current: CpuTimes[]): number | null {
  if (!previous || previous.length === 0 || current.length === 0 || previous.length !== current.length) {
    return null;
  }
  const prev = aggregate(previous);
  const curr = aggregate(current);
  const totalDelta = curr.total - prev.total;
  if (totalDelta <= 0) return null;
  const busyDelta = totalDelta - (curr.idle - prev.idle);
  if (busyDelta < 0) return null;
  return Math.min(100, round1((busyDelta / totalDelta) * 100));
}

export function createSystemSampler(
  osApi: OsApi = defaultOs,
  primeIntervalMs = 250,
  delay: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): () => Promise<SystemSnapshot> {
  let previous: CpuTimes[] | null = null;
  let pending: Promise<SystemSnapshot> | null = null;

  function sampleOnce(): SystemSnapshot {
    let infos: CpuInfoLike[] = [];
    try {
      infos = osApi.cpus() ?? [];
    } catch {
      infos = [];
    }
    const current = cpuTimesOf(infos);
    const cpuPercent = computeCpuPercent(previous, current);
    previous = current;

    let memTotalBytes = 0;
    let memFreeBytes = 0;
    try {
      memTotalBytes = safeNumber(osApi.totalmem());
      memFreeBytes = Math.min(safeNumber(osApi.freemem()), memTotalBytes);
    } catch {
      memTotalBytes = 0;
      memFreeBytes = 0;
    }
    const memUsedBytes = Math.max(0, memTotalBytes - memFreeBytes);
    const memPercent = memTotalBytes > 0 ? round1((memUsedBytes / memTotalBytes) * 100) : 0;

    let loadAverage1Min = 0;
    try {
      loadAverage1Min = safeNumber(osApi.loadavg()?.[0]);
    } catch {
      loadAverage1Min = 0;
    }

    return {
      hostname: safeString(() => osApi.hostname(), "unknown"),
      platform: safeString(() => osApi.platform(), "unknown"),
      arch: safeString(() => osApi.arch(), "unknown"),
      release: safeString(() => osApi.release(), "unknown"),
      cpuModel: infos[0]?.model ? String(infos[0].model) : "Unknown CPU",
      cpuCount: infos.length,
      cpuPercent,
      memTotalBytes,
      memUsedBytes,
      memFreeBytes,
      memPercent,
      loadAverage1Min,
      uptimeSeconds: Math.floor(safeNumber(osApi.uptime())),
      fetchedAt: new Date().toISOString(),
    };
  }

  return () => {
    // Coalesce concurrent calls (e.g. two windows polling at once) so
    // they share one measurement instead of racing the previous sample.
    if (pending) return pending;
    const run = (async () => {
      if (previous === null) {
        // Prime: a single reading cannot give a percentage, so take
        // one, wait briefly, and measure against it.
        sampleOnce();
        await delay(primeIntervalMs);
      }
      return sampleOnce();
    })();
    pending = run;
    // Clear via a microtask attached after the assignment. Clearing in a
    // `finally` inside the async function would run before the assignment
    // on the non-prime path (no await there), leaving the settled promise
    // cached forever and every later call returning the same snapshot.
    void run.finally(() => {
      if (pending === run) pending = null;
    });
    return run;
  };
}
