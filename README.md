# Local Mail Search Demo (Static Site)

This demo shows fast text search across a **fully local** corpus (250k, 1M, or 2M generated mail documents) using only:

- HTML5
- CSS
- JavaScript (main thread + Web Worker)
- IndexedDB (browser-native local storage)

No backend service is required.

## What it demonstrates

- Gmail-style tri-pane interface (folders, message list, reading pane)
- Local inverted index built in a Web Worker with compact bitsets
- Query-time bitset intersection for low-latency full-text style lookups
- IndexedDB caching so subsequent loads skip rebuild work

## Run

Use any static server from this folder.

```bash
# Python
python3 -m http.server 8080

# Then open
http://localhost:8080
```

## Notes

- First load may take time while indexing, depending on selected corpus size and device.
- Rebuild deletes the selected corpus cache entry and rebuilds locally.
- All data is generated and searched in-browser; nothing is sent to a server.
