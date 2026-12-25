import { Plugin } from "@opencode/plugin";
import { AgentInfo } from "./rpc.js";
import { createSystemSampler } from "./system.js";

export default Plugin.define({
  id: "agent-info",
  async setup(ctx) {
    // Sampling state lives in this server process, so the percentages
    // describe the device this server runs on. No config, key, or network
    // call is involved: node:os readings only.
    const sample = createSystemSampler();

    await ctx.rpc.register(AgentInfo, {
      status: async () => sample(),
    });
  },
});
