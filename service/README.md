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

## Deployed on Google Cloud Run

The live service runs at <https://mn-lake-flake-200276465385.us-central1.run.app>
(project `gis5574sandesh`, region `us-central1`, service `mn-lake-flake`).

Settings: 2 vCPU, 2 GiB memory, 2 Gunicorn workers, 300 s request timeout,
**minimum 0 instances** (it scales to zero when nobody is using it) and a small maximum, so cost
stays within the free tier. CPU stays allocated while an instance is up (`--no-cpu-throttling`)
because asynchronous jobs keep computing after the first response has been sent. A run takes
about 15–25 s; after a quiet period the first request also waits 5–20 s for the container to start.

### How it was deployed (Google Cloud Shell)

Run these one at a time in Cloud Shell, from a fresh clone of this repository.

```bash
git clone https://github.com/Sandesh710/mn-lake-futures.git && cd mn-lake-futures
```

```bash
gcloud config set project YOUR_PROJECT_ID
```

```bash
gcloud services enable run.googleapis.com artifactregistry.googleapis.com
```

```bash
gcloud artifacts repositories create mn-lake --repository-format=docker --location=us-central1
```

```bash
gcloud auth configure-docker us-central1-docker.pkg.dev --quiet
```

```bash
docker build -f service/Dockerfile -t us-central1-docker.pkg.dev/$(gcloud config get-value project)/mn-lake/flake:v1 .
```

```bash
docker push us-central1-docker.pkg.dev/$(gcloud config get-value project)/mn-lake/flake:v1
```

```bash
gcloud run deploy mn-lake-flake --image us-central1-docker.pkg.dev/$(gcloud config get-value project)/mn-lake/flake:v1 --region us-central1 --allow-unauthenticated --cpu 2 --memory 2Gi --no-cpu-throttling --min-instances 0 --max-instances 1 --timeout 300 --set-env-vars WSGI_WORKERS=2
```

The deploy prints the service URL. Tell pygeoapi its public address, so links and job
locations point to it rather than to `localhost`:

```bash
gcloud run services update mn-lake-flake --region us-central1 --update-env-vars PYGEOAPI_SERVER_URL=https://YOUR-SERVICE-URL
```

Finally put the same address in `js/config.js` → `flakeService: 'https://YOUR-SERVICE-URL'` and commit.
Check `https://YOUR-SERVICE-URL/processes/flake-lake-simulation` in a browser.

To ship a code change, build and push with a new tag (`flake:v2`) and run the deploy command
again with that tag.

### Monitoring and cost

- Cloud Console → **Cloud Run → mn-lake-flake → Metrics**: "Container instance count" is 0 while
  idle and 1 while in use. **Logs** shows each request and model run.
- Cloud Console → **Billing → Reports** shows spending; a budget alert is set as a safety net.
- The web page pings the service when it opens, so a sleeping instance starts waking while the
  visitor explores. Before a live demo, open the service address a few minutes ahead.

### Turning it off

```bash
gcloud run services delete mn-lake-flake --region us-central1
```

```bash
gcloud artifacts repositories delete mn-lake --location us-central1
```

Then set `flakeService: null` in `js/config.js`; the website keeps working without the
"Try your own settings" section.

## Other hosts

The image listens on `$PORT` (default 8080), so it also runs on Render, Azure Container Apps,
Koyeb, Fly.io or a university VM. Very small free instances (for example 0.1 CPU) work but a run
takes over a minute. On hosts with 2+ vCPU and 1 GB+, set `WSGI_WORKERS=2`.
