FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY backend ./backend
COPY admin ./admin
COPY css ./css
COPY js ./js
COPY sounds ./sounds
COPY index.html ./index.html

EXPOSE 8787

CMD ["python", "-m", "backend.main"]
