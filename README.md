# opencode-agent-info

![Agent info panel in OpenCode](https://raw.githubusercontent.com/zhanmu-tw/opencode-agent-info/main/docs/agent-info.png)

Install the Agent info plugin in OpenCode:

```sh
opencode plugin add opencode-agent-info@latest
```

No key or configuration needed: the server half reads `node:os` directly and shows the CPU and memory usage of the device the OpenCode server runs on, so a session on a remote agent reports that remote device. The panel refreshes every second.

Or add it to `opencode.json` directly:

```json
{
  "plugins": [
    {
      "package": "opencode-agent-info@latest"
    }
  ]
}
```
