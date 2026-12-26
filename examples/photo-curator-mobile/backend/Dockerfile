ARG PYTHON_IMAGE=python:3.13.18-alpine3.23@sha256:bf88c40985006a79ca25458159a4da1dffc457f9ae234e948b2d6df56ca5ebd2
FROM ${PYTHON_IMAGE}

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY backend/requirements.txt ./backend/
RUN python -m pip install --no-cache-dir --disable-pip-version-check -r backend/requirements.txt \
    && python -m pip check \
    && mkdir -m 700 /state && chown 10001:10001 /state
COPY backend/ ./backend/
# A private checkout can have mode 0600. Keep the allowlisted code root-owned
# and readable by the server, independent of the host's umask.
RUN chmod -R a=rX /app/backend
USER 10001:10001
CMD ["python", "-m", "backend.server", "--state", "/state", "--host", "127.0.0.1", "--port", "8743", "--mode", "fixture", "--qr-file", "/state/pair.json"]
