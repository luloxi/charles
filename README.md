# Where did Charles say that?

Public search over Charles Hoskinson's YouTube talks. Ask in any language, get a short answer that cites the videos with a link to the exact minute. Or just search the excerpts.

Live: https://charles.lulox.com.ar

Fan project, not official, not affiliated with IOG.

## Stack (all on the Cloudflare free plan)

- Worker serves the page and the API.
- Workers AI: `@cf/qwen/qwen3-embedding-0.6b` for embeddings (multilingual, so Spanish questions match English talks, truncated to 256 dims) and `@cf/google/gemma-4-26b-a4b-it` for answers (thinking off).
- Vectorize index `charles` (256 dims, cosine). ~12k chunks x 256 = ~3M stored dims, under the 5M free limit.
- One SQLite Durable Object (`Store`) holds videos, chunk text and the daily quota. The account is at the free 10 D1 database limit, and a DO SQLite works the same here.

## Quota

UTC day, global and per IP (hashed): 150 answers and 1500 searches per day globally, 10 answers and 100 searches per IP. Answers also stop when the day's estimated neurons pass 8500, so Workers AI stays under its 10k free neurons. See `LIMITS` in `src/lib.js`.

## Data

Transcripts are English auto-captions downloaded with yt-dlp from the public channel (UCiJiqEvUZxT6isIaXK7RXTg). Chunks are ~2 minute windows with their start second. Ids are `videoId:startSecond`, so re-running ingestion upserts the same rows.

```sh
# backfill: list the channel, download subs, load
yt-dlp --flat-playlist --print "https://www.youtube.com/watch?v=%(id)s" https://www.youtube.com/channel/UCiJiqEvUZxT6isIaXK7RXTg/streams > data/urls.txt
yt-dlp --skip-download --write-auto-subs --sub-langs en --sub-format json3 -o "data/subs/%(id)s.%(ext)s"   --print-to-file "%(id)s	%(upload_date)s	%(duration)s	%(title)s" data/meta.tsv -a data/urls.txt
CHARLES_KEY=... npm run ingest
```

New videos: once a day, on the first request, the Worker reads the channel RSS and marks new videos as pending (the free plan's cron slots are all used). YouTube blocks caption downloads from Workers, so pending videos are loaded from a machine with yt-dlp:

```sh
CHARLES_KEY=... node scripts/ingest.mjs --fetch-pending
```

If the day's AI budget runs out mid-ingest, the script stops and resumes on the next run.

## Dev

```sh
npm test        # chunking, citations, quota
npm run build   # wrangler dry-run bundle
npm run deploy  # wrangler deploy (needs INGEST_KEY secret: wrangler secret put INGEST_KEY)
```
