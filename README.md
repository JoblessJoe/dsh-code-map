# dsh-code-map

A [dsh](https://github.com/JoblessJoe) plugin. It puts a compact map of the chat's repo (files, one-line purpose, top-level symbols with line numbers) into the runtime context once per chat. It also adds a `code_map` tool for any other folder.

The map is built once per working directory per chat, so the prompt prefix stays stable (KV-cache friendly).

## Install

Add `dsh-code-map` to your dsh profile's plugins, then merge `cordis.patch.yml`:

```yaml
- insert:
    - id: code-map
      name: 'dsh-code-map'
      config:
        budgetChars: 6000   # ~1.5k tokens injected at chat start
```

`dsh-code-map-summarize` is an optional CLI that writes one-line file summaries with a model.

MIT
