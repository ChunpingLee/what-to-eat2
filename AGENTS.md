# Repository Agent Guidelines

Read [CLAUDE.md](./CLAUDE.md) for architecture, build/test commands, CloudBase runtime constraints, and product invariants.

## Active WeChat Review Blocker (Standing Context)

- Refer to [docs/wechat-review-issues.md](./docs/wechat-review-issues.md) for the unresolved WeChat Mini Program review rejection (**personal entity rejected due to 「涉及深度合成技术」** from AI image/text import and background LLM enrichment).
- Whenever the user asks about WeChat review, submission (`提审`), rejection (`审核不通过` / `打回`), `深度合成`, or compliance options, read [docs/wechat-review-issues.md](./docs/wechat-review-issues.md) immediately before responding so you have full context on exact trigger points, option tradeoffs, and action plans.
- Do **not** modify or remove existing AI features (`ai-import`, `place-enrich`, `import` UI) unless the user explicitly asks to implement a review fix.
