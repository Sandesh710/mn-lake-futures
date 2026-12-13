# FLake service (Phase B)

A Docker container that turns FLake Explorer into a web service using **pygeoapi**,
the OGC reference implementation of the OGC API standards:

| Standard | Endpoint | What it does |
|---|---|---|
| OGC API – Features | `/collections/lakes/items` | 1,925 lakes with traits, model defaults, baselines and 2080–2099 changes. Filter with query parameters, e.g. `?county=Hennepin`, `?f=html`. |
| OGC API – Processes | `/processes/flake-lake-simulation` | Describes the model run, its inputs and its outputs. |
| | `POST /processes/flake-lake-simulation/execution` | Runs FLake for one lake and scenario. Synchronous by default; send `Prefer: respond-async` to get a job. |
| | `/jobs/{jobId}`, `/jobs/{jobId}/results` | Job status and results (asynchronous pattern). |

The web map uses Features to fill each lake's default settings and Processes to run
"Try your own settings" in the lake panel.

## What runs inside

- `geopython/pygeoapi:0.24.0` base image.
- FLake Explorer at commit `36a03e40148c33f93f06176954293f3fea5c4ccd`, downloaded at build time.
  The build stops if `flake/physics.py` or `data/data_manifest.json` differ from the reviewed
  SHA-256 hashes. The physics, inputs, warm-up (1950–1994), baseline (1995–2014), area-dependent
  snow retention, noleap calendar and statistics are FLake Explorer's own code, unchanged.
- Daily GFDL-ESM4 weather for a lake is downloaded from the FLake Explorer `data-v2.0.0`
  release on first use, checked against the manifest hash, and cached until the container restarts.
- Inputs a visitor can change: mean depth, fetch, snow retention, snow module on/off, sediment
  module on/off, constant light extinction. Anything omitted keeps the catalogue default, so a
  request with no changes reproduces the published results exactly (checked: 735 annual values for
  Riley Lake, SSP2-4.5, identical to the web map's data).

## Run on your own computer

Needs Docker Desktop. From the repository root:

```bash
docker build -f service/Dockerfile -t mn-lake-flake .
```

```bash
docker run --rm -p 8080:8080 mn-lake-flake
```

Then open <http://localhost:8080/> and <http://localhost:8080/processes/flake-lake-simulation>.
To use it from the web map, set `flakeService: 'http://localhost:8080'` in `js/config.js`
and serve the site locally (`python -m http.server`).

Example run:

```bash
curl -X POST http://localhost:8080/processes/flake-lake-simulation/execution -H "Content-Type: application/json" -d "{\"inputs\": {\"lake_id\": \"10000200\", \"scenario\": \"ssp245\", \"mean_depth_m\": 3}}"
```

## Deploy for free on Render (no credit card)

Free instances have 0.1 CPU and 512 MB RAM and sleep after 15 minutes without traffic
(about one minute to wake). A full run takes about 20 s on one CPU and about 75 s on 0.1 CPU;
the web page shows a running timer and polls the job.

1. Make sure the `service/` folder and `.dockerignore` are in the GitHub repository.
2. Sign in at render.com with GitHub.
3. **New → Web Service**, choose the `mn-lake-futures` repository.
4. Settings:
   - Language / Runtime: **Docker**
   - Branch: `main`
   - Dockerfile path: `service/Dockerfile`
   - Docker build context: `.` (the repository root)
   - Instance type: **Free**
   - Health check path: `/conformance`
5. Environment variable: `PYGEOAPI_SERVER_URL` = your service address, e.g. `https://mn-lake-flake.onrender.com`
   (the address Render shows at the top of the service page; no trailing slash).
6. Create the service and wait for the first build (about 5–10 minutes).
7. Check `https://<your-service>/processes/flake-lake-simulation` in a browser.
8. Put the address in `js/config.js` → `flakeService: 'https://<your-service>'` and commit.

The page pings the service when it opens, so a sleeping instance starts waking while the visitor
explores. Before a live demo, open the service address once a minute or two ahead.

## Other hosts

The image listens on `$PORT` (default 8080), so it also runs on Google Cloud Run, Azure Container
Apps, Koyeb, Fly.io or a university VM. On hosts with 2+ vCPU and 1 GB+, set `WSGI_WORKERS=2`.
