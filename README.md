# career-ops-plugin-specstream

A community plugin for [career-ops](https://github.com/career-ops-hq/career-ops)
that finds job postings with [SpecStream](https://specstream.ai) web search.

Maintained by the SpecStream team.

## What it does

- **`search` hook**: `node plugins.mjs run specstream search "<query>"` returns
  postings for a query and, without `--dry-run`, appends the new ones to
  `data/pipeline.md`.

SpecStream is a general web search API over the open web, not an index of job
postings. By default the search is limited to employer ATS hosts
(`job-boards.greenhouse.io`, `boards.greenhouse.io`, `jobs.lever.co`,
`jobs.ashbyhq.com`, `apply.workable.com`, `jobs.smartrecruiters.com`,
`myworkdayjobs.com`), and only single postings are kept: a board's index page,
a hit on another site or a duplicate is dropped. Every result links to the
employer's own posting. The manifest sets `jobPostings: true`, so career-ops
applies `data/blacklist.md`, `title_filter` and `location_filter` and records
what it adds in `data/scan-history.tsv`.

## What leaves your machine

One HTTPS GET per query to `api.specstream.ai` (the only host in
`allowedHosts`), carrying the query text, the result count, the speed, the
domains to search and your key as a Bearer token. Nothing from your CV,
tracker or pipeline is sent.

## Install

```bash
# Once it's in the career-ops registry:
node plugins.mjs add specstream

# Before listing (install from this repo at a pinned commit):
node plugins.mjs add Specstreamai/career-ops-plugin-specstream --sha <40-hex-commit>
```

Then enable + consent. The capability card shows that it contacts
`api.specstream.ai` and reads `SPECSTREAM_API_KEY`:

```bash
node plugins.mjs enable specstream            # shows the capability card
node plugins.mjs enable specstream --confirm  # grants it
```

## Use

```bash
# Preview
node plugins.mjs run specstream search "remote machine learning engineer" --dry-run

# Add the new postings to data/pipeline.md
node plugins.mjs run specstream search "remote machine learning engineer"
```

## Configure

Put `SPECSTREAM_API_KEY=...` in the `.env` of your data root. You can create a
key at [specstream.ai](https://specstream.ai) under "Agents and API keys"; the
API is documented at [specstream.ai/docs](https://specstream.ai/docs).

Optional, in `config/plugins.yml`:

```yaml
plugins:
  specstream:
    enabled: true
    max_results: 10          # results per query, 1-50
    speed: fast              # fast | default
    include_domains:         # replaces the default ATS hosts (up to 20)
      - job-boards.greenhouse.io
      - jobs.ashbyhq.com
    exclude_domains: []
    country: ""              # optional two-letter country code, e.g. "de"
```

Search results come from an index that can lag the live board: check that a
posting is still open before you spend time on it. A failed request stops the
run with the message SpecStream returned (for example a rejected key).

## Develop

No dependencies. Both test files run offline:

```bash
node test/smoke.mjs   # the career-ops plugin contract
node test/unit.mjs    # request shape, result mapping, filters, errors
```

## Credits

The ATS host table, URL cleanup and title parsing are adapted from
[career-ops-plugin-keenable](https://github.com/keenableai/career-ops-plugin-keenable),
and the remote marker and error redaction from
[career-ops-plugin-exa](https://github.com/Codexnever/career-ops-plugin-exa).
Both are MIT; their copyright lines are kept in `LICENSE`.

## Related data and plans

* Side by side: [SerpApi alternative](https://specstream.ai/alternatives/serpapi), [Exa alternative](https://specstream.ai/alternatives/exa), [Tavily alternative](https://specstream.ai/alternatives/tavily), [Firecrawl alternative](https://specstream.ai/alternatives/firecrawl)
* Open samples with DOIs: [SpecStream tools](https://zenodo.org/records/23904369) and [Open Web Authority 100K](https://zenodo.org/records/24798026)
* API reference, quickstarts and the MCP server: [specstream.ai/docs](https://specstream.ai/docs)
* Every request ready to run in Postman: [SpecStream API collection](https://www.postman.com/specstream-9463290/specstream/collection/b1o0cmn/specstream-api)
* Ready datasets searched in plain words: [dataset finder](https://specstream.ai/tools/dataset-finder)
* Current offers: [specstream.ai/deals](https://specstream.ai/deals)
* Monthly plans: Starter $49, Growth $199 and Scale $499, each fee paid back as API credit; Enterprise from $2,500 a month. Every new account starts with $2 of credit, no card: [specstream.ai/pricing](https://specstream.ai/pricing)

## License

MIT
