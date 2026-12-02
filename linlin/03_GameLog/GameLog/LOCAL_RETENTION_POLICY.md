# GameLog Local retention / compaction

- Detailed progress, inventory scans, item-total samples, raw network response records and page snapshots: keep recent 90 days.
- Older progress records are compacted to per-day, per-server, per-character start/end, experience/percent/adena deltas and sample count.
- Older inventory/warehouse scans are compacted to the latest daily snapshot per item type, server and character, retaining Adena and scan count.
- Older item-total snapshots are compacted per day, server and character, retaining the latest item JSON and sample count.
- Legacy summaries without reliable character identity are retained as `legacy_unassigned`; they are never guessed into an account or character.
- Summary rows are validated before deleting their corresponding detailed rows. Any exception rolls back that compaction transaction.
- Hunt sessions, equipment history, and heatmap summary tables are not pruned by this compaction pass.
- Compaction runs at startup and is retryable; existing data is never cleared before daily summaries validate.

`/api/provider/catalog` describes datasets and counts on the local loopback server. The provider endpoint is bound to 127.0.0.1, not the LAN. CORS is limited to the configured homepage origin.
