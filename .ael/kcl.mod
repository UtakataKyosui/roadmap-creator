[package]
name = "roadmapper"
edition = "v0.13.3"
version = "0.1.0"

[dependencies]
ael = { path = ".gen/ael" }
packs = { path = ".gen/packs" }

[ael]
# レイヤー構成の外にある生成物・設定・補助スクリプトは対象外。
ignore = [
  "src/api/generated/**",
  "vite.config.ts",
  "vitest.config.ts",
  "orval.config.ts",
  "void.config.ts",
  "deploy/**",
  "scripts/**",
  "designs/**",
  "public/**",
  # 外部から取り込んだ Agent Skill (docs/agent-skills.md)
  ".agents/**",
]
