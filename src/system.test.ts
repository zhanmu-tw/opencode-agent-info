import { describe, expect, test } from "bun:test";
import { computeCpuPercent, createSystemSampler, type CpuTimes, type OsApi } from "./system.js";

function times(overrides: Partial<CpuTimes> = {}): CpuTimes {
  return { user: 0, nice: 0, sys: 0, idle: 0, irq: 0, sirq: 0, iowait: 0, ...overrides };
}

describe("computeCpuPercent", () => {
  test("returns null with no previous sample", () => {
    expect(computeCpuPercent(null, [times({ user: 10, idle: 90 })])).toBeNull();
  });

  test("measures busy time between two samples, counting iowait as idle", () => {
    const previous = [times({ user: 100, sys: 50, idle: 800, iowait: 50 })];
    const current = [times({ user: 150, sys: 75, idle: 850, iowait: 100 })];
    // Total delta 175, idle+iowait delta 100, busy delta 75 -> 42.9%.
    expect(computeCpuPercent(previous, current)).toBe(42.9);
  });

  test("sums across cores", () => {
    const previous = [times({ user: 100, idle: 100 }), times({ user: 0, idle: 200 })];
    const current = [times({ user: 200, idle: 100 }), times({ user: 100, idle: 200 })];
    expect(computeCpuPercent(previous, current)).toBe(100);
  });

  test("returns null when no time elapsed or the core count changed", () => {
    const sample = [times({ user: 10, idle: 90 })];
    expect(computeCpuPercent(sample, sample)).toBeNull();
    expect(computeCpuPercent(sample, [times({ user: 20, idle: 80 }), times({ user: 5, idle: 95 })])).toBeNull();
  });
});

describe("createSystemSampler", () => {
  function fakeOs(cpuSequence: CpuTimes[][]): OsApi {
    let calls = 0;
    return {
      cpus: () => {
        const index = Math.min(calls, cpuSequence.length - 1);
        calls += 1;
        return cpuSequence[index]!.map((t, i) => ({ model: `Fake CPU ${i}`, times: t }));
      },
      totalmem: () => 8 * 1_073_741_824,
      freemem: () => 2 * 1_073_741_824,
      hostname: () => "remote-agent-1",
      platform: () => "linux",
      arch: () => "arm64",
      release: () => "6.8.0",
      loadavg: () => [1.25, 0.5, 0.25],
      uptime: () => 90_061,
    };
  }

  test("primes itself so the first sample already reports CPU percent", async () => {
    const sample = createSystemSampler(fakeOs([
      [times({ user: 100, idle: 100 })],
      [times({ user: 150, idle: 150 })],
    ]), 250, async () => {});

    const snapshot = await sample();
    expect(snapshot.cpuPercent).toBe(50);
    expect(snapshot.cpuModel).toBe("Fake CPU 0");
    expect(snapshot.cpuCount).toBe(1);
    expect(snapshot.hostname).toBe("remote-agent-1");
    expect(snapshot.platform).toBe("linux");
    expect(snapshot.memTotalBytes).toBe(8 * 1_073_741_824);
    expect(snapshot.memUsedBytes).toBe(6 * 1_073_741_824);
    expect(snapshot.memPercent).toBe(75);
    expect(snapshot.loadAverage1Min).toBe(1.25);
    expect(snapshot.uptimeSeconds).toBe(90_061);
  });

  test("coalesces concurrent calls into one measurement", async () => {
    let cpusCalls = 0;
    const os: OsApi = {
      ...fakeOs([[times({ idle: 100 })], [times({ user: 50, idle: 150 })]]),
      cpus: () => { cpusCalls += 1; return [{ model: "Fake CPU", times: cpusCalls === 1 ? times({ idle: 100 }) : times({ user: 50, idle: 150 }) }]; },
    };
    const sample = createSystemSampler(os, 250, async () => {});
    const [first, second] = await Promise.all([sample(), sample()]);
    expect(first).toBe(second);
    expect(cpusCalls).toBe(2);
  });

  test("keeps sampling on sequential calls instead of caching the first snapshot", async () => {
    const sample = createSystemSampler(fakeOs([
      [times({ idle: 100 })],
      [times({ user: 50, idle: 150 })],
      [times({ user: 100, idle: 200 })],
    ]), 250, async () => {});

    const first = await sample();
    expect(first.cpuPercent).toBe(50);
    const second = await sample();
    expect(second).not.toBe(first);
    expect(second.cpuPercent).toBe(50);
    const third = await sample();
    expect(third).not.toBe(second);
  });

  test("tolerates a failing os and reports zeros instead of throwing", async () => {
    const os: OsApi = {
      cpus: () => { throw new Error("no cpus"); },
      totalmem: () => { throw new Error("no mem"); },
      freemem: () => { throw new Error("no mem"); },
      hostname: () => { throw new Error("no host"); },
      platform: () => "linux",
      arch: () => "x64",
      release: () => "6.0",
      loadavg: () => [0, 0, 0],
      uptime: () => 5,
    };
    const sample = createSystemSampler(os, 250, async () => {});
    const snapshot = await sample();
    expect(snapshot.cpuPercent).toBeNull();
    expect(snapshot.memPercent).toBe(0);
    expect(snapshot.hostname).toBe("unknown");
    expect(snapshot.cpuModel).toBe("Unknown CPU");
  });
});
