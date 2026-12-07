# Repository Agent Guidelines

Read [CLAUDE.md](./CLAUDE.md) for architecture, build/test commands, CloudBase runtime constraints, and product invariants.

## WeChat Review Compliance (Standing Context)

- Refer to [docs/wechat-review-issues.md](./docs/wechat-review-issues.md) for the historical WeChat Mini Program review rejections and compliance boundaries (**personal entity previously rejected for 「涉及深度合成技术」 on 2026-12-04; resolved via rule-based batch import + Tencent printed-text OCR and approved/published on 2026-12-07**).
- Whenever the user asks about WeChat review, submission (`提审`), `深度合成`, OCR import, or compliance options, read [docs/wechat-review-issues.md](./docs/wechat-review-issues.md) immediately before responding.
- Do **not** re-introduce generative AI / LLM features (`ai-import`, `place-enrich`, or AI phrasing) into the live client pages unless the user explicitly states the mini program has upgraded to an enterprise entity and asks to restore them.
