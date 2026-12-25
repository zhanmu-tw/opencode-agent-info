import { Rpc } from "@opencode/plugin/rpc";

const stringField = { type: "string" };
const numberField = { type: "number" };
const nullableNumber = { type: ["number", "null"] };

export const AgentInfo = Rpc.define({
  id: "agent-info",
  methods: {
    status: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          hostname: stringField,
          platform: stringField,
          arch: stringField,
          release: stringField,
          cpuModel: stringField,
          cpuCount: numberField,
          // Null until two CPU samples exist: a single os.cpus() reading
          // carries cumulative times since boot, not a utilisation rate.
          cpuPercent: nullableNumber,
          memTotalBytes: numberField,
          memUsedBytes: numberField,
          memFreeBytes: numberField,
          memPercent: numberField,
          loadAverage1Min: numberField,
          uptimeSeconds: numberField,
          fetchedAt: stringField,
        },
        required: [
          "hostname", "platform", "arch", "release", "cpuModel", "cpuCount",
          "cpuPercent", "memTotalBytes", "memUsedBytes", "memFreeBytes",
          "memPercent", "loadAverage1Min", "uptimeSeconds", "fetchedAt",
        ],
        additionalProperties: false,
      },
    },
  },
  events: {},
});
