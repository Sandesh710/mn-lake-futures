# Minnesota Lake Climate Futures - FLake service (OGC API - Features + Processes)
# Build from the repository root:   docker build -f service/Dockerfile -t mn-lake-flake .
# Run locally:                      docker run --rm -p 8080:8080 mn-lake-flake
ARG BASE_IMAGE=geopython/pygeoapi:0.24.0
FROM ${BASE_IMAGE}

# FLake Explorer at the reviewed commit; the physics engine and the input manifest are hash-checked.
ARG FLAKE_COMMIT=36a03e40148c33f93f06176954293f3fea5c4ccd
ARG PHYSICS_SHA256=981b6f20453c0faaa88485e31181ab41e7d2b9aabe74595bcaf7cb5a573099da
ARG MANIFEST_SHA256=2b7ad9b6e0fbbdf6c57468f6921b601c4793e3d0a0e3fe5367c07d82a595270f

# Keep the image's own numpy 1.26 (its pandas is built against it); FLake imports matplotlib.
RUN /venv/bin/pip install --no-cache-dir "matplotlib>=3.5,<4" "numpy==1.26.4" \
 && /venv/bin/python - <<EOF
import hashlib, io, tarfile, urllib.request
url = 'https://github.com/Sandesh710/flake-explorer/archive/${FLAKE_COMMIT}.tar.gz'
data = urllib.request.urlopen(url, timeout=120).read()
with tarfile.open(fileobj=io.BytesIO(data)) as t:
    root = t.getnames()[0].split('/')[0]
    members = [m for m in t.getmembers() if m.name.startswith(root + '/flake/') or m.name.startswith(root + '/data/')
               or m.name in (root + '/NOTICE.md', root + '/README.md', root + '/CITATION.cff')]
    t.extractall('/opt', members=members, filter='data')
import os; os.rename('/opt/' + root, '/opt/flake-explorer')
sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()
assert sha('/opt/flake-explorer/flake/physics.py') == '${PHYSICS_SHA256}', 'physics hash mismatch'
assert sha('/opt/flake-explorer/data/data_manifest.json') == '${MANIFEST_SHA256}', 'manifest hash mismatch'
print('FLake Explorer ${FLAKE_COMMIT} verified')
EOF

COPY service/flake_service /srv/flake/flake_service
COPY service/data/lakes.geojson /srv/flake/data/lakes.geojson
COPY service/pygeoapi-config.yml /pygeoapi/local.config.yml
COPY service/start.sh /srv/flake/start.sh

ENV PYTHONPATH=/srv/flake:/opt/flake-explorer \
    PYTHONDONTWRITEBYTECODE=1 \
    MPLBACKEND=Agg \
    TMPDIR=/tmp

# Import check at build time, so a broken plugin fails the build rather than the first request.
RUN /venv/bin/python -c "import flake.experiments, flake_service.process; print('plugin ok')" \
 && chmod +x /srv/flake/start.sh && chmod -R a+rwX /tmp

EXPOSE 8080
ENTRYPOINT ["/srv/flake/start.sh"]
